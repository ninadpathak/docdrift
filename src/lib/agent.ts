import { openai } from "@ai-sdk/openai";
import { generateObject, generateText, hasToolCall, stepCountIs, tool } from "ai";
import { z } from "zod";
import { readCache, sha, writeCache } from "./cache";
import { docsSiteFilter, docsUrl, productName, siteDomain } from "./config";
import { isNotFound, mapDocs, scrapeMarkdown, searchDocs, type SearchHit } from "./firecrawl";
import type { Change, ChangelogEntry } from "./changelog";
import {
  buildQueries,
  checkEdit,
  containsLoose,
  dedupeFindings,
  extractTerms,
  isDocsUrl,
  locateQuote,
  normalizeUrl,
  sectionAt,
} from "./text";

export type Finding = {
  id?: string;
  changeId?: string;
  pageUrl: string;
  pageTitle: string;
  currentText: string;
  suggestedText: string;
  reason: string;
  changelogQuote: string;
  support?: string;
  heading?: string;
  contextBefore?: string;
  contextAfter?: string;
};
export type Dropped = { pageUrl: string; currentText?: string; why: string };

export type Outcome = "edits" | "no_change";

export type ChangeResult = {
  change: Change;
  outcome: Outcome;
  note: string;
  findings: Finding[];
  dropped: Dropped[];
};

const MODEL = () => openai(process.env.OPENAI_MODEL ?? "gpt-6.2-sol");
const EFFORT = { openai: { reasoningEffort: "medium" as const } };
const LOW_EFFORT = { openai: { reasoningEffort: "low" as const } };

const MAX_SEARCHES = 8;
const MAX_READS = 12;
const PAGE_CHARS = 24_000;

const TriageSchema = z.object({
  kind: z.enum(["behaviour_change", "new_option_on_existing_feature", "new_feature", "deprecation_or_removal", "bug_fix", "dashboard_or_ui", "internal_or_performance"]),
  subject: z.string().describe("The feature, API, option or CLI command the item is about, in the words the docs would use."),
  docsCouldBeWrong: z
    .boolean()
    .describe("True if existing docs plausibly state something this item contradicts or a list/limit/default it extends."),
  why: z.string().describe("One sentence explaining docsCouldBeWrong."),
  queries: z
    .array(z.string())
    .max(3)
    .describe("Up to 3 short docs searches (2 to 6 words) for the page that documents the subject."),
});
type Triage = z.infer<typeof TriageSchema>;

const triageSystem = () => `You triage one ${productName()} changelog item before anyone searches the docs.

Classify it:
- behaviour_change: an existing, user-facing behaviour now works differently (a default, limit, name, signature, requirement, error).
- new_option_on_existing_feature: an existing feature gains an option, value, platform or integration.
- new_feature: a capability that did not exist before.
- deprecation_or_removal: something documented is deprecated, renamed or removed.
- bug_fix: the product now does what it was meant to do.
- dashboard_or_ui: only the web dashboard changed.
- internal_or_performance: refactors, dependency bumps, speedups, logging, infrastructure.

docsCouldBeWrong is true when a docs page plausibly contains a sentence this item makes false, or a list, limit, default or set of supported values it extends. A bug fix that restores documented behaviour, a dashboard tweak or an internal change leaves the docs correct, so answer false for those unless the item says the documented behaviour itself changed. When an item adds a value, version, platform or option to something that already exists, classify it new_option_on_existing_feature, not new_feature. Only bug_fix, dashboard_or_ui and internal_or_performance items can skip the docs search; every other kind is searched whatever you answer, so still write queries for them.

Queries: name the subject the way the docs would (the SDK function, option key, CLI command or concept), not the changelog's phrasing. Do not include "${siteDomain()}", "docs" or "site:". Prefer one query with the exact identifier and one with the concept in plain words.`;

async function triage(entry: ChangelogEntry, change: Change): Promise<Triage> {
  const { object } = await generateObject({
    model: MODEL(),
    providerOptions: LOW_EFFORT,
    schema: TriageSchema,
    system: triageSystem(),
    prompt: describeChange(entry, change),
    experimental_telemetry: { isEnabled: true, functionId: "docs-drift-triage" },
  });
  return object;
}

function describeChange(entry: ChangelogEntry, change: Change) {
  return [
    `Release: ${entry.title} (${entry.date})`,
    `Section: ${change.section}`,
    change.parent ? `Nested under: ${change.parent}` : "",
    `Changelog item:\n${change.text}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const SKIPPABLE: ReadonlySet<Triage["kind"]> = new Set(["bug_fix", "dashboard_or_ui", "internal_or_performance"]);
export const skipsSearch = (plan: Pick<Triage, "kind" | "docsCouldBeWrong">) => !plan.docsCouldBeWrong && SKIPPABLE.has(plan.kind);

const agentSystem = () => `You keep the ${productName()} documentation (${docsUrl()}) consistent with the product.
You get one changelog item and a shortlist of docs pages found by searching for it. Find the sentences in the current docs that this item makes false or incomplete, and propose the smallest correct edit to each. Concluding that no docs change is needed, after reading the right pages, is a good and common result.

Method
1. Read before you judge. Open the shortlisted pages likely to describe the exact behaviour the item changes (readDocPage). You may not report or dismiss a page you have not read. Long pages come in parts: when a read says truncated, read on with the nextOffset it gives before you decide.
2. Search again (searchDocs) only when the shortlist misses the page that documents the subject. Search with docs vocabulary: the function, option key, CLI command or concept, never the changelog sentence.
3. For each page you read, call reportEdit for every sentence that qualifies, or markUnaffected with a short note.
4. Call finish exactly once, last.

A sentence qualifies when it describes the very behaviour the item changes, and either
- it states something the item reverses (a default, limit, name, signature, requirement, supported list), or
- it lists or defines the exact thing the item extends and now misleads by omission ("supports A and B" when the item adds C).
These do not qualify: pages about related features; new features that no existing sentence describes; dashboard-only, internal or performance changes; bug fixes that make the product match what the docs already say; style, tone or wording improvements; sentences the page already corrects elsewhere.

Edit rules
- currentText: one whole sentence, list item or table row copied character for character from the page markdown, including backticks and link syntax. No fragments, no paraphrase, no ellipsis, no joining of separate lines. Edit prose only, never text inside a fenced code example.
- suggestedText: the replacement for currentText, written the way a good docs author would write it. Add nothing the changelog item does not state.
  - When a word or value is now wrong (a default, limit, name), replace only those words.
  - When the sentence is accurate as far as it goes but now misleads by omission (the item adds an exception, a new option, an extra step), keep the sentence exactly as it is and put the new fact after it in its own short sentence. If the page uses <Note> or <Warning> callouts for caveats like this, a short callout after the sentence is fine.
  - Never bolt the new fact onto the old sentence with a trailing clause (", but ...", ", where ...", ", granting ...", ", and ..."). One idea per sentence, no stacked clauses.
  - Adding one item to a list the sentence already gives ("the SDK or dashboard" to "the SDK, dashboard, or remote MCP server") is fine.
  - Use the page's own voice, person and terms, and keep its markup, links and formatting.
- reason: one sentence naming what the item changed and what the sentence says now.
If a tool rejects your edit, read its message, fix the edit and try again, or drop it.`;

const PROMPT_VERSION = "p6";
/** Same bullet, same prompt version: reuse the saved answer, however old. A failed item is never saved. */
export async function analyzeChange(entry: ChangelogEntry, change: Change): Promise<ChangeResult> {
  const key = sha(`${PROMPT_VERSION}|${change.text}`);
  const saved = readCache<{ at: number; result: ChangeResult }>("changes", key);
  if (saved) return { ...saved.result, change };
  const result = await analyzeFresh(entry, change);
  writeCache("changes", key, { at: Date.now(), result });
  return result;
}

async function analyzeFresh(entry: ChangelogEntry, change: Change): Promise<ChangeResult> {
  const plan = await triage(entry, change);
  const base = { change, findings: [] as Finding[], dropped: [] as Dropped[] };

  if (skipsSearch(plan)) {
    return { ...base, outcome: "no_change", note: plan.why };
  }

  const queries = buildQueries(plan.queries, extractTerms(change.text), 3);
  const pages = new Map<string, string>();
  const titles = new Map<string, string>();
  const readTo = new Map<string, number>();
  const candidates: Finding[] = [];
  const dropped: Dropped[] = [];
  let searches = 0;
  let finished: { outcome: Outcome; note: string } | null = null;
  let fatal: unknown = null;

  const search = async (q: string): Promise<SearchHit[]> => {
    searches++;
    const hits = await searchDocs(q).catch((e) => {
      fatal ??= e;
      throw e;
    });
    for (const h of hits) if (!titles.has(h.url)) titles.set(h.url, h.title);
    return hits;
  };

  const score = new Map<string, { hit: SearchHit; n: number; best: number }>();
  const results = await Promise.all(queries.map(search));
  results.forEach((hits) =>
    hits.forEach((h, rank) => {
      const s = score.get(h.url);
      if (s) { s.n++; s.best = Math.min(s.best, rank); } else score.set(h.url, { hit: h, n: 1, best: rank });
    }),
  );
  if (score.size < 2) {
    const mapped = await mapDocs(plan.subject);
    for (const url of mapped.slice(0, 6)) if (!score.has(url)) score.set(url, { hit: { url, title: titles.get(url) ?? url, description: "" }, n: 0, best: 99 });
  }
  const shortlist = [...score.values()].sort((a, b) => b.n - a.n || a.best - b.best).slice(0, 8).map((s) => s.hit);

  const read = async (url: string) => {
    const cached = pages.get(url);
    if (cached !== undefined) return cached;
    const md = await scrapeMarkdown(url);
    pages.set(url, md);
    return md;
  };

  await generateText({
    model: MODEL(),
    providerOptions: EFFORT,
    system: agentSystem(),
    prompt: [
      describeChange(entry, change),
      `Triage: ${plan.kind}. Subject: ${plan.subject}. ${plan.why}`,
      `Shortlist (searched: ${queries.map((q) => `"${q}"`).join(", ") || "nothing"}):`,
      shortlist.length
        ? shortlist.map((h, i) => `${i + 1}. ${h.title}: ${h.url}${h.description ? `\n   ${h.description.slice(0, 200)}` : ""}`).join("\n")
        : "No pages found. Search with different docs vocabulary, or finish with no_change if the subject has no docs.",
      `Budget: ${MAX_READS} page reads, ${Math.max(0, MAX_SEARCHES - searches)} more searches.`,
    ].join("\n\n"),
    stopWhen: [hasToolCall("finish"), stepCountIs(18)],
    experimental_telemetry: { isEnabled: true, functionId: "docs-drift-change" },
    tools: {
      searchDocs: tool({
        description: `Search the live ${productName()} docs. Returns page URLs, titles and snippets.`,
        inputSchema: z.object({ query: z.string().describe("2 to 6 words of docs vocabulary") }),
        execute: async ({ query }) => {
          if (searches >= MAX_SEARCHES) return { error: "Search budget used up. Work with the pages you have, or finish." };
          return { results: await search(query) };
        },
      }),
      readDocPage: tool({
        description: `Read one ${docsSiteFilter()} page as markdown, ${PAGE_CHARS} characters at a time. Quote edits from this text exactly.`,
        inputSchema: z.object({ url: z.string(), offset: z.number().int().min(0).optional().describe("Character offset to continue a truncated page") }),
        execute: async ({ url: raw, offset = 0 }) => {
          const url = normalizeUrl(raw);
          if (!url || !isDocsUrl(url)) return { error: `Only ${docsUrl()} pages can be read.` };
          if (!pages.has(url) && pages.size >= MAX_READS) return { error: "Read budget used up. Decide with the pages you have read, then finish." };
          const md = await read(url).catch((e) => {
            if (!isNotFound(e)) fatal ??= e;
            return `__error__ ${String(e?.message ?? e)}`;
          });
          if (md.startsWith("__error__")) return { url, error: `Could not load the page: ${md.slice(10)}` };
          if (looksMissing(md)) return { url, error: "This URL did not return a docs page (empty or 404). Do not report it." };
          const reached = readTo.get(url) ?? 0;
          if (offset > reached) return { url, error: `Read the page in order. Continue from offset ${reached}.` };
          const end = Math.min(md.length, offset + PAGE_CHARS);
          readTo.set(url, Math.max(readTo.get(url) ?? 0, end));
          const more = end < md.length;
          return {
            url,
            title: titles.get(url) ?? titleFromMarkdown(md) ?? prettify(url),
            totalChars: md.length,
            markdown: md.slice(offset, end),
            ...(more ? { truncated: true, nextOffset: end, note: "More of this page follows. Read on with nextOffset before deciding." } : {}),
          };
        },
      }),
      reportEdit: tool({
        description: "Propose one edit to one sentence on a page you have read.",
        inputSchema: z.object({
          pageUrl: z.string(),
          currentText: z.string().describe("Copied exactly from the page markdown"),
          suggestedText: z.string(),
          reason: z.string().describe("One sentence: what the item changed and what the sentence says now"),
        }),
        execute: async (f) => {
          const url = normalizeUrl(f.pageUrl);
          const page = url ? pages.get(url) : undefined;
          if (!url || page === undefined) return { rejected: true, message: "Read the page with readDocPage first." };
          if (looksMissing(page)) return { rejected: true, message: "That page did not load as docs content. Do not report it." };
          const loc = locateQuote(page, f.currentText);
          if (!loc) return { rejected: true, message: "currentText is not on the page. Copy one sentence or line from the markdown word for word." };
          if (loc.issue === "in_code") return { rejected: true, message: "That text is inside a fenced code example. Edit prose sentences only." };
          if (loc.issue === "fragment") return { rejected: true, message: "currentText starts or ends mid-sentence. Quote the whole sentence, list item or table row." };
          if (!loc.exact) {
            return {
              rejected: true,
              message: `currentText differs from the page. The page says exactly:\n${loc.text}\nResubmit with this as currentText and a suggestedText that keeps its markup.`,
            };
          }
          const check = checkEdit(f.currentText, f.suggestedText);
          if (!check.ok) return { rejected: true, message: check.reason };
          if (candidates.some((c) => c.pageUrl === url && c.currentText === loc.text)) return { rejected: true, message: "You already reported this sentence." };
          candidates.push({
            pageUrl: url,
            pageTitle: titles.get(url) ?? titleFromMarkdown(page) ?? prettify(url),
            currentText: loc.text,
            suggestedText: f.suggestedText.trim(),
            reason: f.reason.trim(),
            changelogQuote: change.text,
            heading: loc.heading || undefined,
            contextBefore: loc.before || undefined,
            contextAfter: loc.after || undefined,
          });
          return { recorded: candidates.length };
        },
      }),
      markUnaffected: tool({
        description: "Record that a page you read needs no change for this item.",
        inputSchema: z.object({ pageUrl: z.string(), note: z.string().describe("Short: why the page stays correct") }),
        execute: async (u) => {
          const url = normalizeUrl(u.pageUrl);
          if (!url || !readTo.has(url)) return { rejected: true, message: "Only pages you have read can be marked unaffected." };
          const total = pages.get(url)!.length;
          if ((readTo.get(url) ?? 0) < total) {
            return { rejected: true, message: `You have read ${readTo.get(url)} of ${total} characters. Read the rest with nextOffset before marking it unaffected.` };
          }
          return { ok: true };
        },
      }),
      finish: tool({
        description: "Conclude. Call once, after every read page is reported or marked unaffected.",
        inputSchema: z.object({
          outcome: z.enum(["edits", "no_change"]),
          note: z.string().describe("One sentence for the reviewer: which pages change and why, or why the docs stay correct"),
        }),
        execute: async (r) => {
          finished = { outcome: r.outcome, note: r.note.trim() };
          return { ok: true };
        },
      }),
    },
  });

  if (fatal) throw fatal;
  const findings = await verify(change, dedupeFindings(candidates), pages, dropped);
  findings.forEach((f, i) => {
    f.id = `${change.id}-e${i + 1}`;
    f.changeId = change.id;
  });

  const done = finished as { outcome: Outcome; note: string } | null;
  let note: string;
  if (findings.length) {
    note = done?.outcome === "edits" && done.note && findings.length === candidates.length
      ? done.note
      : findings.length === candidates.length
        ? `${findings.length} edit${findings.length === 1 ? "" : "s"} confirmed.`
        : `${findings.length} of ${candidates.length} proposed edits confirmed; the check rejected the rest.`;
  }
  else if (candidates.length) note = `The agent proposed ${candidates.length} edit${candidates.length === 1 ? "" : "s"}; the check rejected ${candidates.length === 1 ? "it" : "all of them"}. ${dropped[0]?.why ?? ""}`.trim();
  else note = done?.note || (pages.size ? "Read the matching pages and found nothing this item makes wrong." : "No docs page describes this behaviour.");

  return {
    ...base,
    outcome: findings.length ? "edits" : "no_change",
    note,
    findings,
    dropped,
  };
}

const VerdictSchema = z.object({
  sameBehaviour: z.boolean().describe("The docs sentence describes the exact behaviour the changelog item changes."),
  itemMakesItWrong: z.boolean().describe("Read with the changelog item, the sentence is now false or misleading by omission."),
  notAlreadyCovered: z.boolean().describe("The surrounding section does not already say what the edit adds."),
  editSupported: z.boolean().describe("Every claim the edit adds or changes is stated in the changelog item."),
  editMinimal: z
    .boolean()
    .describe("The edit changes only what the item makes wrong, or keeps the sentence and adds one short sentence stating the new fact, with no rewording for style."),
  readsWell: z
    .boolean()
    .describe(
      "The edited text reads at least as well as the original as documentation: one idea per sentence, no clause bolted onto the old sentence, no stacked clauses, the page's voice and terms. A new fact in its own short sentence passes.",
    ),
  support: z.string().describe("The exact words from the changelog item that justify the new text. Empty if none."),
  note: z.string().describe("One sentence: why you confirm or reject."),
});

const VERIFY_SYSTEM = `You check one proposed documentation edit against one changelog item. You did not write the edit. Reject unless every check passes; a missed edit costs less than a wrong one.
Judge the writing as a docs editor would. "You can trigger a task from another task and wait for the result, but sandboxed tasks can't trigger other tasks by default." reads worse than keeping the first sentence and adding "Sandboxed tasks can't trigger other tasks by default." on its own.
Judge only this sentence. Other sentences in the section can get their own edits.`;

async function verify(change: Change, candidates: Finding[], pages: Map<string, string>, dropped: Dropped[]): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const f of candidates) {
    const page = pages.get(f.pageUrl) ?? "";
    const loc = locateQuote(page, f.currentText);
    const section = loc ? sectionAt(page, loc.start) : f.currentText;
    const { object: v } = await generateObject({
      model: MODEL(),
      providerOptions: EFFORT,
      schema: VerdictSchema,
      system: VERIFY_SYSTEM,
      prompt: [
        `Changelog item:\n"""${change.text}"""`,
        change.parent ? `It is nested under: "${change.parent}"` : "",
        `Docs page: ${f.pageTitle} (${f.pageUrl})`,
        `Section of the page that contains the sentence:\n"""${section}"""`,
        `Sentence:\n"""${f.currentText}"""`,
        `Proposed replacement:\n"""${f.suggestedText}"""`,
        `Proposer's reason: ${f.reason}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      experimental_telemetry: { isEnabled: true, functionId: "docs-drift-verify" },
    });
    const failed = (
      [
        [v.sameBehaviour, "the sentence describes a different behaviour"],
        [v.itemMakesItWrong, "the sentence is still correct after this change"],
        [v.notAlreadyCovered, "the section already says this"],
        [v.editSupported, "the edit adds claims the changelog item does not make"],
        [v.editMinimal, "the edit rewrites more than the change requires"],
        [v.readsWell, "the edit reads worse than the original"],
        [containsLoose(change.text, v.support), "no words in the changelog item support it"],
      ] as const
    ).filter(([ok]) => !ok);
    if (failed.length) {
      dropped.push({ pageUrl: f.pageUrl, currentText: f.currentText, why: `${capitalize(failed.map(([, w]) => w).join("; "))}. ${v.note}`.trim() });
    } else {
      out.push({ ...f, support: v.support.trim() });
    }
  }
  return out;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const looksMissing = (md: string) => md.trim().length < 400 || /^#?\s*(404|page not found)/im.test(md.slice(0, 400));

function titleFromMarkdown(md: string) {
  const h = md.match(/^#\s+(.+)$/m);
  return h ? h[1].replace(/[*`]/g, "").trim() : undefined;
}

function prettify(url: string) {
  const last = new URL(url).pathname.split("/").filter(Boolean).pop() ?? url;
  return last.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase());
}
