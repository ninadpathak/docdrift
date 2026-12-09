import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { configure, tasks, wait } from "@trigger.dev/sdk";
import { productName } from "../src/lib/config";
import { OUT, readAnalysis, readChangelog, writeAnalysis } from "../src/lib/state";
import { wordDiff } from "../src/lib/text";
import { isStalled } from "../src/lib/outcome";
import type { ChangelogEntry } from "../src/lib/changelog";

const secretKey = process.env.TRIGGER_SECRET_KEY;
configure({ secretKey });
const PORT = Number(process.env.PORT ?? 4310);
const HOST = process.env.HOST ?? "127.0.0.1";
const DEMO = process.env.DOCDRIFT_DEMO === "1";
const UI = join(import.meta.dirname, "ui.html");
const UI_MD = join(import.meta.dirname, "ui-md.js");

type Res = ServerResponse;
const json = (res: Res, code: number, body: unknown) =>
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));

class HttpError extends Error {
  constructor(public code: number, message: string) {
    super(message);
  }
}

function readBody(req: IncomingMessage): Promise<any> {
  return new Promise((ok, fail) => {
    let b = "";
    req.on("data", (c: Buffer) => {
      b += c;
      if (b.length > 100_000) fail(new HttpError(413, "Request body too large"));
    });
    req.on("end", () => {
      try {
        ok(b ? JSON.parse(b) : {});
      } catch {
        fail(new HttpError(400, "Request body is not valid JSON"));
      }
    });
    req.on("error", fail);
  });
}

function allEntries(): ChangelogEntry[] {
  const list = readChangelog() ?? [];
  const dir = join(OUT, "analysis");
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      const slug = f.replace(/\.json$/, "");
      if (!f.endsWith(".json") || list.some((e) => e.slug === slug)) continue;
      const a = safeAnalysis(slug);
      if (a?.entry) list.unshift(a.entry);
    }
  }
  return list;
}

function safeAnalysis(slug: string) {
  try {
    return readAnalysis(slug);
  } catch {
    return null;
  }
}

const withIds = (a: any) => ({ ...a, findings: (a?.findings ?? []).map((f: any, i: number) => ({ ...f, id: f.id ?? `f${i + 1}` })) });

function summarize(e: ChangelogEntry) {
  const a = safeAnalysis(e.slug);
  const findings = a?.findings ?? [];
  const approved = a?.decisions ? Object.values(a.decisions).filter((d) => d === "approved").length : null;
  return {
    ...e,
    status: a?.status ?? "new",
    edits: a ? findings.length : null,
    approved,
    stalled: isStalled(a),
  };
}

function findEntry(slug: string) {
  const e = allEntries().find((x) => x.slug === slug);
  if (!e) throw new HttpError(404, `No changelog entry "${slug}"`);
  return e;
}

async function analyze(slug: string) {
  if (DEMO) throw new HttpError(409, "Analysis is off in demo mode. Run the server without DOCDRIFT_DEMO to analyze.");
  if (!secretKey) throw new HttpError(503, "TRIGGER_SECRET_KEY is not set, so the server cannot start a run. Add it to .env and restart.");
  const entry = findEntry(slug);
  const prev = safeAnalysis(slug);
  if (prev && ["queued", "analyzing", "deciding"].includes(prev.status) && !isStalled(prev)) {
    throw new HttpError(409, "A run for this entry is still in progress. Wait for it to finish.");
  }
  const run = await tasks.trigger("analyze-changelog-entry", entry);
  writeAnalysis(slug, { entry, findings: [], changes: [], status: "queued", runId: run.id, summary: "", analyzedAt: new Date().toISOString() });
  if (prev?.status === "awaiting_review" && prev.approvalTokenId) {
    await wait.completeToken(prev.approvalTokenId, { approved: false, note: "Superseded by a re-analysis" }).catch(() => {});
  }
  return { runId: run.id };
}

async function decide(slug: string, body: any) {
  const raw = safeAnalysis(slug);
  if (!raw || raw.status !== "awaiting_review") throw new HttpError(409, "This entry is not waiting for review. Reload to see its current state.");
  const a = withIds(raw);
  const given = body?.decisions ?? {};
  const decisions: Record<string, "approved" | "dismissed"> = {};
  for (const f of a.findings) {
    const d = given[f.id];
    if (d !== "approved" && d !== "dismissed") throw new HttpError(400, "Every edit needs a decision before the review can be sent.");
    decisions[f.id] = d;
  }
  const approved = Object.values(decisions).filter((d) => d === "approved").length;
  const note = typeof body?.note === "string" ? body.note.slice(0, 2000) : undefined;
  const status = approved === 0 ? "dismissed" : approved === a.findings.length ? "approved" : "partially_approved";

  if (DEMO) {
    writeAnalysis(slug, { ...raw, status, decisions, note, decidedAt: new Date().toISOString() });
    return { status };
  }
  if (!secretKey) throw new HttpError(503, "TRIGGER_SECRET_KEY is not set, so the server cannot resume the run. Add it to .env and restart.");
  if (!raw.approvalTokenId) throw new HttpError(409, "This analysis has no waitpoint to complete. Re-analyze the entry.");
  // The file is the record of the decision. Resuming the run is bookkeeping, and the run is gone if a restarted
  // `trigger dev` cancelled it, so a failed resume does not lose the reviewer's decision.
  writeAnalysis(slug, { ...raw, status, decisions, note, decidedAt: new Date().toISOString() });
  await wait.completeToken(raw.approvalTokenId, { approved: approved > 0, note, decisions }).catch((e) => {
    console.warn(`Recorded the decision for ${slug}, but could not resume its run: ${e?.message ?? e}`);
  });
  return { status };
}

export function createReviewServer() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      const port = (server.address() as AddressInfo | null)?.port;
      const allowed = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
      if (!allowed.has(String(req.headers.host ?? ""))) throw new HttpError(403, "This server only answers requests addressed to localhost.");
      if (req.method === "POST") {
        const origin = req.headers.origin;
        if (origin && !allowed.has(origin.replace(/^https?:\/\//, ""))) throw new HttpError(403, "Cross-site requests are not allowed.");
        if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) throw new HttpError(415, "Send JSON with Content-Type: application/json.");
      }
      if (req.method === "GET" && url.pathname === "/") {
        return res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(readFileSync(UI));
      }
      if (req.method === "GET" && url.pathname === "/ui-md.js") {
        return res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" }).end(readFileSync(UI_MD));
      }
      if (req.method === "GET" && url.pathname === "/api/entries") {
        return json(res, 200, {
          entries: allEntries().map(summarize),
          demo: DEMO,
          canAnalyze: !DEMO && !!secretKey,
          productName: productName(),
        });
      }
      const m = url.pathname.match(/^\/api\/(entry|analyze|decide)\/([\w-]+)$/);
      if (m) {
        const [, kind, slug] = m;
        if (kind === "entry" && req.method === "GET") {
          const entry = findEntry(slug);
          const raw = safeAnalysis(slug);
          const analysis = raw ? withIds(raw) : null;
          if (analysis) {
            analysis.stalled = isStalled(raw);
            for (const f of analysis.findings) f.diff = wordDiff(f.currentText ?? "", f.suggestedText ?? "");
          }
          return json(res, 200, { entry, analysis });
        }
        if (kind === "analyze" && req.method === "POST") return json(res, 200, await analyze(slug));
        if (kind === "decide" && req.method === "POST") return json(res, 200, await decide(slug, await readBody(req)));
        return json(res, 405, { error: "Method not allowed" });
      }
      json(res, 404, { error: "Not found" });
    } catch (err: any) {
      const code = err instanceof HttpError ? err.code : 500;
      json(res, code, { error: String(err?.message ?? err) });
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createReviewServer();
  let port = PORT;
  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE" && port < PORT + 20) {
      port++;
      server.listen(port, HOST);
      return;
    }
    throw err;
  });
  server.listen(port, HOST, () => {
    const actual = (server.address() as AddressInfo | null)?.port ?? port;
    console.log(`Review UI on http://localhost:${actual}${DEMO ? " (demo mode)" : ""}, reading ${OUT}/`);
  });
}
