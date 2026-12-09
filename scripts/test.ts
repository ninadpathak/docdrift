// Checks for pure functions and the review server. No network beyond loopback, no API keys. Run: npx tsx scripts/test.ts
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "docdrift-test-"));
process.env.DOCDRIFT_OUT = dir;
process.env.DOCDRIFT_DEMO = "1";

const { changelogFromEvent, fetchChanges, parseChangelog, parseChanges } = await import("../src/lib/changelog");
const firecrawl = await import("../src/lib/firecrawl");
const t = await import("../src/lib/text");
const state = await import("../src/lib/state");
const { entryOutcome, isStalled } = await import("../src/lib/outcome");
const { skipsSearch } = await import("../src/lib/agent");
const { renderInline } = await import("./ui-md.js");
const { createReviewServer } = await import("./review-server");

let passed = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
    passed++;
  } catch (e) {
    console.error(`FAIL ${name}`);
    throw e;
  }
};

test("normalizeUrl strips hash, query, trailing slash and www", () => {
  assert.equal(t.normalizeUrl("http://www.trigger.dev/docs/tasks/overview/?a=1#retries"), "https://trigger.dev/docs/tasks/overview");
  assert.equal(t.normalizeUrl("not a url"), null);
  assert.ok(t.isDocsUrl("https://trigger.dev/docs/runs/metadata"));
  assert.ok(!t.isDocsUrl("https://trigger.dev/changelog/v4"));
  assert.ok(!t.isDocsUrl("https://trigger.dev/docsearch"));
});

test("cleanBullet removes link markup, PR refs and credits", () => {
  assert.equal(
    t.cleanBullet("Add `maxDuration` to [batch](https://x.dev/b) triggers (#2210, #2214) thanks @someone"),
    "Add `maxDuration` to batch triggers",
  );
  assert.equal(t.cleanBullet("Escaped \\`code\\` and \\_under\\_"), "Escaped `code` and _under_");
});

test("extractTerms finds code spans, flags, dotted calls, camelCase and env vars", () => {
  const terms = t.extractTerms("Use `metadata.set()` with --env-file, runs.retrieve, idempotencyKeyTTL and TRIGGER_SECRET_KEY. e.g. this");
  assert.deepEqual(terms, ["metadata.set()", "--env-file", "runs.retrieve", "idempotencyKeyTTL", "TRIGGER_SECRET_KEY"]);
});

test("buildQueries keeps planner queries first, strips site noise, adds uncovered terms, caps count", () => {
  const q = t.buildQueries(["site:trigger.dev/docs run metadata limits", "metadata size"], ["metadata", "maxSize", "a", "b"], 3);
  assert.deepEqual(q, ["run metadata limits", "metadata size", "maxSize"]);
});

const PAGE = `# Run metadata

Attach data to a run with [metadata](/docs/runs/metadata#set) while it executes.

## Limits

The maximum size of the metadata object is **64KB**. Larger payloads are rejected.
Metadata is stored for 30 days after the run completes.

## Using \`metadata.set()\`

Call \`metadata.set()\` inside a task to update a key.
`;

test("locateQuote: exact match keeps model text and returns context and heading", () => {
  const m = t.locateQuote(PAGE, "The maximum size of the metadata object is **64KB**.");
  assert.ok(m && m.exact);
  assert.equal(m.text, "The maximum size of the metadata object is **64KB**.");
  assert.equal(m.heading, "Limits");
  assert.equal(m.after, "Larger payloads are rejected. Metadata is stored for 30 days after the run completes.");
  assert.equal(m.before, "");
});

test("locateQuote: loose match returns the page's own markup", () => {
  const m = t.locateQuote(PAGE, "The maximum size of the metadata object is 64KB.");
  assert.ok(m && !m.exact);
  assert.equal(m.text, "The maximum size of the metadata object is **64KB**.");
  const link = t.locateQuote(PAGE, "Attach data to a run with metadata while it executes.");
  assert.ok(link && !link.exact);
  assert.equal(link.text, "Attach data to a run with [metadata](/docs/runs/metadata#set) while it executes.");
  const code = t.locateQuote(PAGE, "Call metadata.set() inside a task");
  assert.equal(code?.text, "Call `metadata.set()` inside a task");
  assert.equal(code?.heading, "Using metadata.set()");
});

test("locateQuote: rejects text that is not on the page or too short", () => {
  assert.equal(t.locateQuote(PAGE, "The maximum size is 256KB."), null);
  assert.equal(t.locateQuote(PAGE, "64 kb!"), null, "loose matching needs a sentence, not a fragment");
});

test("sectionAt returns the section around an offset", () => {
  const at = PAGE.indexOf("Metadata is stored");
  const s = t.sectionAt(PAGE, at);
  assert.ok(s.startsWith("## Limits"));
  assert.ok(!s.includes("Using"));
});

test("wordDiff marks only the changed words", () => {
  const d = t.wordDiff("The maximum size is 64KB.", "The maximum size is 256KB.");
  assert.deepEqual(d, [
    { op: "eq", text: "The maximum size is " },
    { op: "del", text: "64KB" },
    { op: "ins", text: "256KB" },
    { op: "eq", text: "." },
  ]);
  for (const [x, y] of [
    ["Trigger.dev supports Bun 1.1 and 1.2.", "Trigger.dev supports Bun 1.1, 1.2 and 1.3."],
    ["If you don't set `retry.maxAttempts`, a failed task is not retried.", "If you don't set `retry.maxAttempts`, a failed task is retried up to 3 times."],
  ]) {
    const ops = t.wordDiff(x, y);
    assert.equal(ops.filter((o) => o.op !== "ins").map((o) => o.text).join(""), x, "eq+del rebuilds the old text");
    assert.equal(ops.filter((o) => o.op !== "del").map((o) => o.text).join(""), y, "eq+ins rebuilds the new text");
  }
  // A tie between keeping "and" and keeping "1.2" goes to the content word, so nothing reads as 1.2 becoming 1.3.
  const bun = t.wordDiff("Trigger.dev supports Bun 1.1 and 1.2.", "Trigger.dev supports Bun 1.1, 1.2 and 1.3.");
  assert.ok(bun.some((o) => o.op === "eq" && o.text.trim() === "1.2"), JSON.stringify(bun));
  assert.ok(!bun.some((o) => o.op === "del" && /1\.2/.test(o.text)), JSON.stringify(bun));
  assert.deepEqual(bun.filter((o) => o.op === "ins").map((o) => o.text.trim()), [",", "and 1.3"]);
  const retry = t.wordDiff("a failed task is not retried.", "a failed task is retried up to 3 times.");
  assert.deepEqual(retry.filter((o) => o.op !== "eq").map((o) => o.text.trim()), ["not", "up to 3 times"]);
  assert.equal(t.wordDiff("same", "same").length, 1);
});

test("checkEdit accepts a minimal factual edit", () => {
  const r = t.checkEdit("The maximum size of the metadata object is **64KB**.", "The maximum size of the metadata object is **256KB**.");
  assert.ok(r.ok);
});

test("checkEdit rejects identical, cosmetic, bloated and rewritten edits", () => {
  const c = "The maximum size of the metadata object is 64KB.";
  assert.ok(!t.checkEdit(c, c).ok);
  const cosmetic = t.checkEdit(c, "The maximum size of the metadata object is `64KB`");
  assert.ok(!cosmetic.ok && /cosmetic/i.test(cosmetic.reason));
  assert.ok(!t.checkEdit(c, `${c} ${"It also supports many other things that the changelog never mentioned at all. ".repeat(2)}`).ok);
  const rewrite = t.checkEdit(c, "Metadata objects can hold up to 256KB of JSON per run.");
  assert.ok(!rewrite.ok && /rewrites/.test(rewrite.reason));
  assert.ok(!t.checkEdit("Short.", "Shorter.").ok);
});

test("checkEdit rejects a new fact bolted onto the old sentence and accepts it as its own sentence", () => {
  const c = "You can also [trigger a task from another task](https://trigger.dev/docs/triggering), and wait for the result.";
  const bolted = t.checkEdit(c, "You can also [trigger a task from another task](https://trigger.dev/docs/triggering), and wait for the result, but sandboxed tasks can't trigger other tasks by default.");
  assert.ok(!bolted.ok && /own short sentence/.test(bolted.reason));
  assert.ok(t.checkEdit(c, `${c} Sandboxed tasks can't trigger other tasks by default.`).ok);
  const h = "It reads the new message off `.in`, fires `onTurnStart`, runs your `run()` function, and pipes `streamText()` chunks onto `.out`.";
  assert.ok(!t.checkEdit(h, h.replace(/\.$/, ", where a control record marks the turn's start.")).ok);
  // Adding an item to a list inside the sentence is a small, natural change.
  const l = "They can also be activated, disabled, edited, and deleted without deploying new code by using the SDK or dashboard.";
  assert.ok(t.checkEdit(l, l.replace("SDK or dashboard", "SDK, dashboard, or remote MCP server")).ok);
});

test("checkEdit lets a kept original take a new sentence of any length up to the cap", () => {
  assert.ok(t.checkEdit("Secrets are hidden.", "Secrets are hidden. The New environment variable dialog now starts with Secret value on.").ok);
  const c = "Run `npx trigger.dev dev` first.";
  assert.ok(t.checkEdit(c, `${c} The dev command now also watches your trigger.config.ts file for any changes.`).ok);
  const long = t.checkEdit(c, `${c} ${"This sentence keeps going on and on. ".repeat(5)}`);
  assert.ok(!long.ok && /limit 150/.test(long.reason));
});

test("checkEdit does not let a sentence follow a table row", () => {
  const row = "| `turn-complete` | The current turn finished. |";
  const r = t.checkEdit(row, `${row} Agents also mark the start of a turn.`);
  assert.ok(!r.ok);
});

test("checkEdit rejects an edit that changes the original and adds a sentence", () => {
  const c = "Saving a variable with an empty value stores it as an empty\nstring (your task sees the variable set to `\"\"`), which is different from deleting the variable\n(where your task does not see it at all).";
  const r = t.checkEdit(c, "Saving a variable with an empty value stores it as an empty\nstring (your task sees the variable set to `\"\"`), which is different from deleting the variable. Deleting a dev branch override restores the inherited Development value.");
  assert.ok(!r.ok && /word for word/.test(r.reason));
  // Replacing words in place is still fine.
  assert.ok(t.checkEdit("The maximum size of the metadata object is 64KB.", "The maximum size of the metadata object is 256KB.").ok);
});

test("sentences splits on sentence ends but not inside code spans or abbreviations", () => {
  assert.deepEqual(t.sentences("Call `sandbox.scopes` first (e.g. in `init`). Then run it."), ["Call `sandbox.scopes` first (e.g. in `init`).", "Then run it."]);
  assert.equal(t.longestSentence("One two three. Four five."), 3);
});

test("containsLoose matches support phrases regardless of markup", () => {
  assert.ok(t.containsLoose("Raised the metadata limit to `256KB`.", "metadata limit to 256KB"));
  assert.ok(!t.containsLoose("Raised the metadata limit to 256KB.", "limit is 1MB"));
  assert.ok(!t.containsLoose("anything", ""));
});

test("dedupeFindings keeps the first proposal per page sentence", () => {
  const f = [
    { pageUrl: "https://trigger.dev/docs/a/", currentText: "The limit is **64KB**." },
    { pageUrl: "https://trigger.dev/docs/a", currentText: "The limit is 64KB." },
    { pageUrl: "https://trigger.dev/docs/b", currentText: "The limit is 64KB." },
  ];
  assert.equal(t.dedupeFindings(f).length, 2);
});

test("parseChangelog reads dated entries and skips duplicates", () => {
  const md = `November 20

[**Run metadata 256KB**](https://trigger.dev/changelog/metadata-256kb)

Metadata can now hold \\\`256KB\\\`.

[**Run metadata 256KB**](https://trigger.dev/changelog/metadata-256kb)

November 18

[**v4.8.10**](https://trigger.dev/changelog/v4-8-10)

![img](x.png)
Patch release.
`;
  const e = parseChangelog(md);
  assert.deepEqual(
    e.map((x) => [x.date, x.slug, x.summary]),
    [
      ["November 20", "metadata-256kb", "Metadata can now hold `256KB`."],
      ["November 18", "v4-8-10", "Patch release."],
    ],
  );
});

test("parseChanges: sections, wrapped bullets, nested bullets, prose, stop marker", () => {
  const md = `# v4.8.10

5 improvements

## Improvements

- Raised the run metadata limit from 64KB to 256KB
  for all plans ([#2210](https://github.com/x/pull/2210))
- Retries:
  - \`maxAttempts\` now defaults to 3 instead of 1 when not set
- ok

## Bug fixes

The dev CLI now reloads environment variables from .env files when they change on disk.

## How to upgrade

- Run npx trigger.dev@latest update
`;
  const c = parseChanges(md, "v4-8-10");
  assert.deepEqual(
    c.map((x) => [x.id, x.section, x.text, x.parent ?? null]),
    [
      ["v4-8-10-1", "Improvements", "Raised the run metadata limit from 64KB to 256KB for all plans", null],
      ["v4-8-10-2", "Improvements", "`maxAttempts` now defaults to 3 instead of 1 when not set", "Retries:"],
      ["v4-8-10-3", "Bug fixes", "The dev CLI now reloads environment variables from .env files when they change on disk.", null],
    ],
  );
});

test("state: planCheck queues new entries, holds queued ones, retries after the hold", () => {
  const entries = [
    { slug: "a", date: "November 20", title: "A", url: "u", summary: "s" },
    { slug: "b", date: "November 19", title: "B", url: "u", summary: "s" },
  ];
  state.baseline([entries[1]]);
  const now = Date.parse("2026-11-28T06:00:00Z");
  const p1 = state.planCheck(entries, 5, now);
  assert.deepEqual(p1.fresh.map((e) => e.slug), ["a"]);
  state.markQueued(p1.fresh, now);
  assert.ok(state.planCheck(entries, 5, now + 60_000).unchanged, "queued entry is held");
  assert.deepEqual(state.planCheck(entries, 5, now + 3 * 3600_000).fresh.map((e) => e.slug), ["a"], "retried after the hold");
  state.markAnalyzed(entries[0]);
  assert.ok(state.planCheck(entries, 5, now + 4 * 3600_000).unchanged);
  // A recorded release is never read again, even when its summary on the changelog is edited.
  const edited = [{ ...entries[0], summary: "edited later" }, entries[1]];
  assert.ok(state.planCheck(edited, 5, now + 5 * 3600_000).unchanged, "edited entry is not re-analyzed");
  assert.equal(state.loadState().queued?.a, undefined);
  assert.throws(() => state.readAnalysis("../etc"));
});

test("buildQueries keeps a slot for the item's own identifier when the planner fills every slot", () => {
  assert.deepEqual(t.buildQueries(["run metadata limit", "metadata size", "payload limits"], ["metadata.set()"], 3), ["run metadata limit", "metadata size", "metadata.set()"]);
});

test("containsLoose accepts short numeric and version support phrases", () => {
  assert.ok(t.containsLoose("Raised the run metadata limit from 64KB to 256KB.", "256KB"));
  assert.ok(t.containsLoose("The CLI and the worker now support Bun 1.3.", "Bun 1.3"));
  assert.ok(!t.containsLoose("Raised the limit to 256KB.", "1MB"));
});

const FENCED = `# Retries

\`\`\`ts
// Tasks are not retried by default.
export const task = ...
\`\`\`

Tasks are not retried by default. Set \`retry\` to change it.

The limit is 64KB per run, shared by all keys.
`;

test("locateQuote skips a match inside a code fence and prefers the prose sentence", () => {
  const m = t.locateQuote(FENCED, "Tasks are not retried by default.");
  assert.ok(m && !m.issue);
  assert.ok(m.start > FENCED.indexOf("\n\`\`\`\n"), "match is after the fence");
  assert.equal(m.after, "Set `retry` to change it.");
  assert.deepEqual(t.codeFenceRanges("a\n```\nx\n```\nb\n~~~\nopen").length, 2);
});

test("locateQuote flags code-only and mid-sentence matches", () => {
  assert.equal(t.locateQuote("Intro.\n\n```\nconst a = 1; // the default is 3 attempts\n```\n", "the default is 3 attempts")?.issue, "in_code");
  assert.equal(t.locateQuote(FENCED, "64KB per run")?.issue, "fragment");
  assert.equal(t.locateQuote(FENCED, "The limit is 64KB per run")?.issue, "fragment", "stops before a comma clause");
  assert.equal(t.locateQuote(FENCED, "The limit is 64KB per run, shared by all keys.")?.issue, undefined);
  assert.equal(t.locateQuote("| Metadata size | 64KB | 64KB |", "| Metadata size | 64KB | 64KB |")?.issue, undefined, "table row");
  assert.equal(t.locateQuote("- `maxAttempts` defaults to 1", "`maxAttempts` defaults to 1")?.issue, undefined, "list item");
  assert.equal(t.locateQuote("See [the guide](/docs/x) for more.", "See the guide for more.")?.issue, undefined, "link markup");
  assert.equal(t.locateQuote("<Note>Machines default to small-1x for every task.</Note>", "Machines default to small-1x for every task.")?.issue, undefined, "MDX callout");
  assert.equal(t.locateQuote("<Note>Machines default to small-1x</Note>", "Machines default to small-1x")?.issue, undefined, "MDX callout without a period");
  assert.equal(t.locateQuote("```\n// The limit is 64KB per run.\n```\n\nThe limit is 64KB per run, shared by keys.\n", "The limit is 64KB per run")?.issue, "fragment", "the prose match's problem is reported, not the code match");
});

test("entryOutcome: failures without edits keep the entry open; edits go to review; clean runs close", () => {
  assert.deepEqual(entryOutcome(5, 1, 0, 0).status, "failed");
  assert.equal(entryOutcome(5, 1, 0, 0).markAnalyzed, false);
  assert.match(entryOutcome(5, 1, 0, 0).summary, /^1 of 5 changelog items failed/);
  assert.match(entryOutcome(2, 2, 0, 0).summary, /^All 2 changelog items failed/);
  assert.deepEqual(entryOutcome(5, 1, 2, 1), { status: "awaiting_review", markAnalyzed: true, summary: "5 changelog items checked, 2 edits on 1 page. 1 item failed and can be retried with Re-analyze." });
  assert.deepEqual(entryOutcome(3, 0, 0, 0), { status: "no_docs_impact", markAnalyzed: true, summary: "3 changelog items checked, no docs edits needed." });
});

test("isStalled: deciding after 5 minutes, analyzing after 70", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  assert.ok(isStalled({ status: "deciding", decidingAt: at(6) }, now));
  assert.ok(!isStalled({ status: "deciding", decidingAt: at(2) }, now));
  assert.ok(!isStalled({ status: "deciding" }, now), "no timestamp: not stalled");
  assert.ok(isStalled({ status: "analyzing", analyzedAt: at(71) }, now));
  assert.ok(!isStalled({ status: "awaiting_review", analyzedAt: at(900) }, now));
});

test("skipsSearch only trusts 'no docs impact' for bug fixes, dashboard and internal items", () => {
  assert.ok(skipsSearch({ kind: "bug_fix", docsCouldBeWrong: false }));
  assert.ok(skipsSearch({ kind: "dashboard_or_ui", docsCouldBeWrong: false }));
  assert.ok(!skipsSearch({ kind: "new_feature", docsCouldBeWrong: false }));
  assert.ok(!skipsSearch({ kind: "new_option_on_existing_feature", docsCouldBeWrong: false }));
  assert.ok(!skipsSearch({ kind: "behaviour_change", docsCouldBeWrong: false }));
  assert.ok(!skipsSearch({ kind: "bug_fix", docsCouldBeWrong: true }));
});

test("renderInline: markdown renders, markup hides, highlights wrap only visible text", () => {
  assert.equal(
    renderInline([{ text: "The max is ", cls: "s" }, { text: "**64KB**", cls: "del" }, { text: ".", cls: "s" }]),
    '<span class="s">The max is </span><del><strong>64KB</strong></del><span class="s">.</span>',
  );
  // A code span split by a highlight still renders as code on both sides of the split, with no stray backticks.
  const split = renderInline([{ text: "Call `metadata.", cls: "s" }, { text: "set", cls: "del" }, { text: "()` now.", cls: "s" }]);
  assert.equal(split, '<span class="s">Call <code>metadata.</code></span><del><code>set</code></del><span class="s"><code>()</code> now.</span>');
  assert.ok(!split.includes("`"));
  assert.equal(renderInline([{ text: "See [the guide](/docs/x) <b>" }]), 'See <span class="ln">the guide</span> &lt;b&gt;');
  assert.equal(renderInline([{ text: "Bun 1.1", cls: "s" }, { text: ", 1.2 ", cls: "ins" }, { text: "and", cls: "s" }]), '<span class="s">Bun 1.1</span><ins>, 1.2</ins><span class="s"> and</span>');
  assert.equal(renderInline([{ text: "a `<script>` b" }]), "a <code>&lt;script&gt;</code> b");
  assert.equal(renderInline([{ text: "Accept an IANA " }, { text: "`timezone`", cls: "mark" }, { text: "." }]), "Accept an IANA <mark><code>timezone</code></mark>.");
  assert.equal(renderInline([{ text: "2 ** 3 and a_b_c" }]), "2 ** 3 and a_b_c", "loose asterisks and underscores stay literal");
});

/* ------------------------------------------------------------------ review server */

const F = (id: string, text: string) => ({ id, pageUrl: "https://trigger.dev/docs/x", pageTitle: "X", currentText: text, suggestedText: `${text} Now.`, reason: "r", changelogQuote: "q" });
const entryOf = (slug: string) => ({ slug, date: "November 1", title: slug, url: `https://trigger.dev/changelog/${slug}`, summary: "" });
mkdirSync(join(dir, "analysis"), { recursive: true });
writeFileSync(join(dir, "changelog.json"), JSON.stringify(["pending", "stuck"].map(entryOf)));
const pendingFile = join(dir, "analysis", "pending.json");
const pending = { entry: entryOf("pending"), status: "awaiting_review", approvalTokenId: "w", analyzedAt: new Date().toISOString(), findings: [F("p-e1", "The limit is 64KB."), F("p-e2", "Retries are off.")], changes: [] };
writeFileSync(pendingFile, JSON.stringify(pending));
writeFileSync(join(dir, "analysis", "stuck.json"), JSON.stringify({ entry: entryOf("stuck"), status: "deciding", decidingAt: new Date(Date.now() - 10 * 60_000).toISOString(), findings: [], changes: [] }));

const server = createReviewServer();
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const port = (server.address() as AddressInfo).port;
const call = (method: string, path: string, opts: { headers?: Record<string, string>; body?: string } = {}) =>
  new Promise<{ status: number; body: any }>((ok, fail) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...opts.headers } }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => {
        let body: any = b;
        try { body = JSON.parse(b); } catch { /* html or js */ }
        ok({ status: res.statusCode!, body });
      });
    });
    req.on("error", fail);
    req.end(opts.body);
  });
const JSONH = { "content-type": "application/json" };

await test("server: serves the page and its module, refuses other Host names", async () => {
  assert.equal((await call("GET", "/")).status, 200);
  assert.equal((await call("GET", "/ui-md.js")).status, 200);
  assert.equal((await call("GET", "/api/entries", { headers: { host: "evil.example" } })).status, 403, "DNS rebinding");
  assert.equal((await call("GET", "/api/entries", { headers: { host: `localhost:${port}` } })).status, 200);
});

await test("server: blocks cross-site and non-JSON posts without touching the file", async () => {
  const body = JSON.stringify({ decisions: { "p-e1": "approved", "p-e2": "approved" } });
  assert.equal((await call("POST", "/api/decide/pending", { headers: { "content-type": "text/plain" }, body })).status, 415);
  assert.equal((await call("POST", "/api/decide/pending", { headers: { ...JSONH, origin: "https://evil.example" }, body })).status, 403);
  assert.equal((await call("POST", "/api/decide/pending", { headers: { ...JSONH, origin: "null" }, body })).status, 403);
  assert.equal(JSON.parse(readFileSync(pendingFile, "utf8")).status, "awaiting_review");
});

await test("server: validates decisions, then records them per edit (demo mode)", async () => {
  assert.equal((await call("POST", "/api/decide/pending", { headers: JSONH, body: "{bad" })).status, 400);
  assert.equal((await call("POST", "/api/decide/pending", { headers: JSONH, body: JSON.stringify({ decisions: { "p-e1": "approved" } }) })).status, 400);
  const ok = await call("POST", "/api/decide/pending", { headers: { ...JSONH, origin: `http://localhost:${port}` }, body: JSON.stringify({ decisions: { "p-e1": "approved", "p-e2": "dismissed" } }) });
  assert.deepEqual([ok.status, ok.body], [200, { status: "partially_approved" }]);
  const saved = JSON.parse(readFileSync(pendingFile, "utf8"));
  assert.deepEqual(saved.decisions, { "p-e1": "approved", "p-e2": "dismissed" });
  assert.equal((await call("POST", "/api/decide/pending", { headers: JSONH, body: JSON.stringify({ decisions: {} }) })).status, 409, "already decided");
});

await test("server: flags a stalled decision, rejects bad routes and demo analysis", async () => {
  const entry = await call("GET", "/api/entry/stuck");
  assert.equal(entry.body.analysis.stalled, true);
  assert.equal((await call("GET", "/api/entries")).body.entries.find((e: any) => e.slug === "stuck").stalled, true);
  assert.equal((await call("POST", "/api/analyze/stuck", { headers: JSONH, body: "{}" })).status, 409);
  assert.equal((await call("GET", "/api/entry/nope")).status, 404);
  assert.equal((await call("GET", "/api/entry/..%2Fetc")).status, 404);
  assert.equal((await call("DELETE", "/api/entry/pending")).status, 405);
});

await test("parseChanges: screenshot text on the page is not a change", () => {
  const md = [
    "![Image for x](https://x/y.png)",
    "",
    "You can now search your logs across all runs in an environment.",
    "",
    "## Ask Trigger",
    "",
    "Payment processor timeout: retry budget exhausted for order 1043",
    "",
    "ERRORcheckout-payments: Payment declined: card authorization refused for order 1042run\\_7f3k9q2w",
    "",
    "The checkout errors start right after the gateway 503 at 10:11:53, so the provider is the likely cause.",
    "",
    "- Ask Trigger can now search your logs for you.",
  ].join("\n");
  const c = parseChanges(md, "logs");
  assert.deepEqual(c.map((x) => x.text), ["You can now search your logs across all runs in an environment.", "Ask Trigger can now search your logs for you."]);
});

test("changelogFromEvent reads the changelog page from a Firecrawl page event and ignores anything else", () => {
  const markdown = "November 18\n\n[**v4.8.10**](https://trigger.dev/changelog/v4-8-10)\n\nPatch release.\n";
  const page = (url: string, md = markdown) => ({ type: "batch_scrape.page", success: true, id: "job", data: [{ markdown: md, metadata: { sourceURL: url } }] });
  assert.deepEqual(changelogFromEvent(page("https://trigger.dev/changelog/"))?.map((e) => e.slug), ["v4-8-10"]);
  assert.equal(changelogFromEvent(page("https://trigger.dev/docs")), null);
  assert.equal(changelogFromEvent(page("https://trigger.dev/changelog", "")), null);
  assert.equal(changelogFromEvent({ ...page("https://trigger.dev/changelog"), success: false, error: "timeout" }), null);
  assert.equal(changelogFromEvent({ type: "batch_scrape.page", success: true, id: "job" }), null);
});

/** Replace fetch for one block: every Firecrawl call gets `status` and `body`. */
async function withFetch(status: number, body: unknown, fn: (calls: string[]) => Promise<void>) {
  const real = globalThis.fetch;
  const calls: string[] = [];
  process.env.FIRECRAWL_API_KEY = "test-key";
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = real;
    delete process.env.FIRECRAWL_API_KEY;
  }
}

await test("Firecrawl failures throw instead of looking like an empty search, and only a 404 counts as a miss", async () => {
  await withFetch(402, { success: false, error: "Insufficient credits" }, async (calls) => {
    await assert.rejects(firecrawl.searchDocs("sandbox scopes oidc tokens"), (e: unknown) => /402/.test(String(e)) && !firecrawl.isNotFound(e));
    await assert.rejects(firecrawl.mapDocs("sandbox scopes"), /402/);
    assert.equal(calls.length, 2);
  });
  // A failed search is not saved, so the next call asks Firecrawl again.
  await withFetch(200, { success: true, data: { web: [] } }, async (calls) => {
    await firecrawl.searchDocs("sandbox scopes oidc tokens");
    assert.equal(calls.length, 1);
  });
  assert.ok(firecrawl.isNotFound(new Error("Firecrawl /scrape failed: 404 Not found")));
  assert.ok(!firecrawl.isNotFound(new Error("Firecrawl /scrape failed: 429 Rate limited")));
});

await test("fetchChanges scrapes an entry page once and reuses it, so re-analyzing costs no credits", async () => {
  const entry = { slug: "v9-9-9", date: "December 1", title: "v9.9.9", url: "https://trigger.dev/changelog/v9-9-9", summary: "" };
  const page = (md: string) => ({ success: true, data: { markdown: md } });
  await withFetch(200, page("- The first bullet of this release changes a default value."), async (calls) => {
    assert.equal((await fetchChanges(entry)).length, 1);
    assert.equal(calls.length, 1);
  });
  await withFetch(200, page("- Something else entirely, which should never be read."), async (calls) => {
    assert.equal((await fetchChanges(entry)).length, 1);
    assert.equal(calls.length, 0);
  });
});

await test("a rate-limited Firecrawl call waits as asked and retries", async () => {
  const real = globalThis.fetch;
  let n = 0;
  process.env.FIRECRAWL_API_KEY = "test-key";
  globalThis.fetch = (async () => {
    n++;
    return n === 1
      ? new Response(JSON.stringify({ success: false, error: "Rate limit exceeded. Please retry after 0s" }), { status: 429 })
      : new Response(JSON.stringify({ success: true, links: ["https://trigger.dev/docs/limits"] }), { status: 200 });
  }) as typeof fetch;
  try {
    assert.deepEqual(await firecrawl.mapDocs("rate limited query"), ["https://trigger.dev/docs/limits"]);
    assert.equal(n, 2);
  } finally {
    globalThis.fetch = real;
    delete process.env.FIRECRAWL_API_KEY;
  }
  const headers = (v: string | null) => ({ headers: { get: () => v } });
  assert.equal(firecrawl.retryAfterMs(headers("5"), ""), 5000);
  assert.equal(firecrawl.retryAfterMs(headers(null), "please retry after 23s, resets at"), 23000);
  assert.equal(firecrawl.retryAfterMs(headers("600"), ""), 60000);
});

await test("a live scrape that returns no content throws, so the entry is retried instead of marked analyzed", async () => {
  const entry = { slug: "v9-9-8", date: "December 1", title: "v9.9.8", url: "https://trigger.dev/changelog/v9-9-8", summary: "" };
  await withFetch(200, { success: true, data: { markdown: "" } }, async () => {
    await assert.rejects(fetchChanges(entry), /no content/);
  });
});

test("env vars point DocDrift at any product domain, docs subdomain, and changelog URL", () => {
  const prev = {
    domain: process.env.DOCDRIFT_SITE_DOMAIN,
    docs: process.env.DOCDRIFT_DOCS_URL,
    changelog: process.env.DOCDRIFT_CHANGELOG_URL,
    name: process.env.DOCDRIFT_PRODUCT_NAME,
  };
  try {
    process.env.DOCDRIFT_SITE_DOMAIN = "acme.dev";
    process.env.DOCDRIFT_DOCS_URL = "https://docs.acme.dev";
    process.env.DOCDRIFT_CHANGELOG_URL = "https://acme.dev/releases";
    process.env.DOCDRIFT_PRODUCT_NAME = "Acme";

    assert.ok(t.isDocsUrl("https://docs.acme.dev/guides/webhooks"));
    assert.ok(!t.isDocsUrl("https://acme.dev/releases/v2"));
    assert.ok(!t.isDocsUrl("https://trigger.dev/docs/tasks"));
    assert.deepEqual(t.buildQueries(["site:docs.acme.dev Acme webhooks retry"], ["retry"], 3), ["webhooks retry"]);

    const md = [
      "December 1",
      "[v2.1.0](https://acme.dev/releases/v2-1-0)",
      "Added webhook signing.",
      "November 28",
      "[**v2.0.0**](/releases/v2-0-0)",
      "New CLI.",
    ].join("\n\n");
    const entries = parseChangelog(md);
    assert.deepEqual(
      entries.map((e) => [e.slug, e.title, e.url, e.summary]),
      [
        ["v2-1-0", "v2.1.0", "https://acme.dev/releases/v2-1-0", "Added webhook signing."],
        ["v2-0-0", "v2.0.0", "https://acme.dev/releases/v2-0-0", "New CLI."],
      ],
    );
    const ev = { type: "batch_scrape.page", success: true, id: "j", data: [{ markdown: md, metadata: { sourceURL: "https://acme.dev/releases/" } }] };
    assert.deepEqual(changelogFromEvent(ev)?.map((e) => e.slug), ["v2-1-0", "v2-0-0"]);
  } finally {
    for (const [k, v] of [
      ["DOCDRIFT_SITE_DOMAIN", prev.domain],
      ["DOCDRIFT_DOCS_URL", prev.docs],
      ["DOCDRIFT_CHANGELOG_URL", prev.changelog],
      ["DOCDRIFT_PRODUCT_NAME", prev.name],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

server.close();
rmSync(dir, { recursive: true, force: true });
console.log(`${passed} checks passed`);
