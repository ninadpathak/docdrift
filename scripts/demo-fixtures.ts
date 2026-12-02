import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Finding } from "../src/lib/agent";
import type { ChangelogEntry } from "../src/lib/changelog";
import type { ChangeRow } from "../src/trigger/drift-agent";

const dir = process.argv[2];
if (!dir) {
  console.error("Usage: npx tsx scripts/demo-fixtures.ts <dir>");
  process.exit(1);
}
if (resolve(dir) === resolve("out") && existsSync(join(dir, "changelog.json")) && !process.argv.includes("--force")) {
  console.error("out/ already has a changelog. Pass --force to overwrite it, or use another directory.");
  process.exit(1);
}
rmSync(join(dir, "analysis"), { recursive: true, force: true });
mkdirSync(join(dir, "analysis"), { recursive: true });

const D = "https://trigger.dev/docs";
const C = "https://trigger.dev/changelog";
const e = (slug: string, date: string, title: string, summary: string): ChangelogEntry => ({ slug, date, title, url: `${C}/${slug}`, summary });

const entries: ChangelogEntry[] = [
  e("v4-9-0", "November 26", "v4.9.0: larger metadata, retry defaults and Bun 1.3", "Run metadata grows to 256KB, retries default to three attempts, and the CLI supports Bun 1.3."),
  e("idempotency-key-ttl", "November 26", "Idempotency keys expire after 30 days", "Keys now expire after 30 days by default instead of 24 hours, and the TTL is configurable per trigger."),
  e("realtime-streams-v2", "November 24", "Realtime streams v2", "Streams survive reconnects and can be read from any point with a cursor."),
  e("dashboard-run-filters", "November 21", "Saved run filters in the dashboard", "Save the run filters you use most and share them with your team."),
  e("v4-8-12", "November 19", "v4.8.12", "Faster cold starts for deployed workers and a fix for machine presets on batch triggers."),
  e("v4-8-11", "November 14", "v4.8.11", "The dev command loads .env.local and warns about unused environment variables."),
  e("queue-concurrency-keys", "November 12", "Per-tenant concurrency with queue keys", "Concurrency keys now apply per queue, so one tenant cannot use up another's slots."),
  e("v4-8-10", "November 7", "v4.8.10", "Batch trigger accepts up to 1,000 items and returns run handles in input order."),
  e("preview-branches-ga", "November 3", "Preview branches are generally available", "Every pull request can get its own isolated environment with its own runs and env vars."),
  e("schedules-timezones", "October 30", "Timezones for declarative schedules", "Declarative schedules accept an IANA timezone, and DST changes are handled for you."),
];

const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

const row = (id: string, section: string, text: string, outcome: ChangeRow["outcome"], note: string, findings = 0, extra: Partial<ChangeRow> = {}): ChangeRow => ({
  id, section, text, outcome, note, findings, dropped: extra.rejected?.length ?? 0, ...extra,
});

const v490Findings: Finding[] = [
  {
    id: "v4-9-0-1-e1", changeId: "v4-9-0-1",
    pageUrl: `${D}/runs/metadata`, pageTitle: "Run metadata",
    heading: "Size limit",
    contextBefore: "Metadata is stored as JSON alongside the run and returned by [`runs.retrieve()`](/docs/management/runs/retrieve).",
    currentText: "The maximum size of the metadata object is **64KB**.",
    suggestedText: "The maximum size of the metadata object is **256KB**.",
    contextAfter: "If you exceed the limit, the `metadata.set()` call throws a `MetadataTooLargeError`.",
    reason: "The release raises the metadata limit from 64KB to 256KB, and this sentence still states 64KB.",
    changelogQuote: "Raised the run metadata limit from 64KB to 256KB for all plans.",
    support: "Raised the run metadata limit from 64KB to 256KB",
  },
  {
    id: "v4-9-0-1-e2", changeId: "v4-9-0-1",
    pageUrl: `${D}/limits`, pageTitle: "Limits",
    heading: "Run metadata",
    contextBefore: "",
    currentText: "| Metadata size | 64KB | 64KB | 64KB |",
    suggestedText: "| Metadata size | 256KB | 256KB | 256KB |",
    contextAfter: "",
    reason: "The limits table lists 64KB on every plan; the release sets 256KB for all plans.",
    changelogQuote: "Raised the run metadata limit from 64KB to 256KB for all plans.",
    support: "from 64KB to 256KB for all plans",
  },
  {
    id: "v4-9-0-2-e1", changeId: "v4-9-0-2",
    pageUrl: `${D}/errors-retrying`, pageTitle: "Errors and retrying",
    heading: "Default retry behaviour",
    contextBefore: "Retries apply to every attempt that throws an uncaught error.",
    currentText: "If you don't set `retry.maxAttempts`, a failed task is not retried.",
    suggestedText: "If you don't set `retry.maxAttempts`, a failed task is retried up to 3 times.",
    contextAfter: "You can change the default for all tasks in your `trigger.config.ts` file.",
    reason: "Tasks without retry settings now default to three attempts, but this sentence says they are never retried.",
    changelogQuote: "`retry.maxAttempts` now defaults to 3 when a task does not set it.",
    support: "now defaults to 3 when a task does not set it",
  },
  {
    id: "v4-9-0-3-e1", changeId: "v4-9-0-3",
    pageUrl: `${D}/guides/frameworks/bun`, pageTitle: "Bun guide",
    heading: "Supported versions",
    contextBefore: "The Bun runtime is supported for both `dev` and `deploy`.",
    currentText: "Trigger.dev supports Bun 1.1 and 1.2.",
    suggestedText: "Trigger.dev supports Bun 1.1, 1.2 and 1.3.",
    contextAfter: "Older versions may work but are not tested.",
    reason: "The release adds Bun 1.3 support; this list of supported versions stops at 1.2.",
    changelogQuote: "The CLI and the worker now support Bun 1.3.",
    support: "now support Bun 1.3",
  },
];

const analyses: Record<string, any> = {
  "v4-9-0": {
    status: "awaiting_review",
    approvalTokenId: "waitpoint_demo_v490",
    runId: "run_demo_v490",
    analyzedAt: ago(42),
    findings: v490Findings,
    changes: [
      row("v4-9-0-1", "Improvements", "Raised the run metadata limit from 64KB to 256KB for all plans.", "edits", "Two pages state the old 64KB limit.", 2),
      row("v4-9-0-2", "Improvements", "`retry.maxAttempts` now defaults to 3 when a task does not set it.", "edits", "The retrying guide says tasks without settings are not retried.", 1),
      row("v4-9-0-3", "Improvements", "The CLI and the worker now support Bun 1.3.", "edits", "The Bun guide lists supported versions and stops at 1.2.", 1, {
        rejected: [{ pageUrl: `${D}/cli-dev`, currentText: "The dev command runs your tasks with Node.js or Bun.", why: "The sentence is still correct after this change. It names no versions, so adding 1.3 is not needed." }],
      }),
      row("v4-9-0-4", "Dashboard", "The runs table remembers its column widths.", "no_change", "Dashboard-only change; no docs page describes column widths."),
      row("v4-9-0-5", "Bug fixes", "Fixed `wait.for()` resuming a few seconds early when the duration crossed midnight UTC.", "no_change", "A bug fix that makes the product match the documented behaviour of wait.for()."),
      row("v4-9-0-6", "Bug fixes", "Fixed a crash in `trigger.dev deploy` when the project path contained spaces.", "no_change", "Read the deploy CLI page; it does not mention paths with spaces, so it stays correct.", 0),
    ],
    summary: "6 changelog items checked, 4 edits on 4 pages.",
  },
  "idempotency-key-ttl": {
    status: "awaiting_review",
    approvalTokenId: "waitpoint_demo_idem",
    runId: "run_demo_idem",
    analyzedAt: ago(130),
    findings: [
      {
        id: "idempotency-key-ttl-1-e1", changeId: "idempotency-key-ttl-1",
        pageUrl: `${D}/idempotency`, pageTitle: "Idempotency",
        heading: "Key expiration",
        contextBefore: "An idempotency key is scoped to the task it was used with.",
        currentText: "Idempotency keys expire after 24 hours, after which the same key triggers a new run.",
        suggestedText: "Idempotency keys expire after 30 days by default, after which the same key triggers a new run.",
        contextAfter: "Set `idempotencyKeyTTL` to keep a key for a shorter or longer time.",
        reason: "The default expiry changed from 24 hours to 30 days.",
        changelogQuote: "Idempotency keys now expire after 30 days by default instead of 24 hours.",
        support: "expire after 30 days by default instead of 24 hours",
      },
    ],
   
    changes: [
      row("idempotency-key-ttl-1", "Changes", "Idempotency keys now expire after 30 days by default instead of 24 hours.", "edits", "The idempotency page states the old 24 hour expiry.", 1),
      row("idempotency-key-ttl-2", "Changes", "Pass `idempotencyKeyTTL` to any trigger call to override the expiry.", "no_change", "The idempotency page already documents idempotencyKeyTTL on trigger calls.", 0),
      row("idempotency-key-ttl-3", "Changes", "Expired keys are cleaned up within an hour.", "failed", "The analysis run for this item failed. Re-analyze the entry to retry."),
    ],
    summary: "3 changelog items checked, 1 edit on 1 page. 1 item failed and can be retried with Re-analyze.",
  },
  "realtime-streams-v2": { status: "analyzing", runId: "run_demo_streams", analyzedAt: ago(1), findings: [], changes: [], summary: "" },
  "dashboard-run-filters": {
    status: "no_docs_impact", analyzedAt: ago(60 * 26), findings: [],
    changes: [
      row("dashboard-run-filters-1", "Changes", "Save any combination of run filters and give it a name.", "no_change", "Dashboard-only change; the docs do not describe run filters."),
      row("dashboard-run-filters-2", "Changes", "Saved filters are shared with everyone in the project.", "no_change", "Dashboard-only change; no docs sentence covers filter sharing."),
    ],
    summary: "2 changelog items checked, no docs edits needed.",
  },
  "v4-8-12": {
    status: "partially_approved", analyzedAt: ago(60 * 50), decidedAt: ago(60 * 47),
    decisions: { "v4-8-12-2-e1": "approved", "v4-8-12-2-e2": "dismissed" },
    findings: [
      {
        id: "v4-8-12-2-e1", changeId: "v4-8-12-2", pageUrl: `${D}/machines`, pageTitle: "Machines", heading: "Batch triggers",
        contextBefore: "", currentText: "Machine presets set with `machine` apply to single triggers.",
        suggestedText: "Machine presets set with `machine` apply to single triggers and batch triggers.", contextAfter: "",
        reason: "Batch triggers now respect the machine preset.", changelogQuote: "`batchTrigger` now respects the `machine` option on each item.", support: "now respects the `machine` option",
      },
      {
        id: "v4-8-12-2-e2", changeId: "v4-8-12-2", pageUrl: `${D}/triggering`, pageTitle: "Triggering", heading: "Options",
        contextBefore: "", currentText: "Options such as `delay` and `ttl` can be set per item in a batch.",
        suggestedText: "Options such as `delay`, `ttl` and `machine` can be set per item in a batch.", contextAfter: "",
        reason: "The machine option now applies per batch item.", changelogQuote: "`batchTrigger` now respects the `machine` option on each item.", support: "respects the `machine` option on each item",
      },
    ],
   
    changes: [
      row("v4-8-12-1", "Improvements", "Deployed workers start up to 40% faster.", "no_change", "Performance change; no docs sentence states cold start times."),
      row("v4-8-12-2", "Bug fixes", "`batchTrigger` now respects the `machine` option on each item.", "edits", "Two pages describe where machine presets apply.", 2),
    ],
    summary: "2 changelog items checked, 2 edits on 2 pages.",
  },
  "v4-8-11": {
    status: "approved", analyzedAt: ago(60 * 24 * 13), decidedAt: ago(60 * 24 * 12),
    decisions: { "v4-8-11-1-e1": "approved" },
    findings: [
      {
        id: "v4-8-11-1-e1", changeId: "v4-8-11-1", pageUrl: `${D}/deploy-environment-variables`, pageTitle: "Environment variables", heading: "Local development",
        contextBefore: "", currentText: "In development, the CLI loads variables from your `.env` file.",
        suggestedText: "In development, the CLI loads variables from your `.env` and `.env.local` files.", contextAfter: "",
        reason: "The dev command now also loads .env.local.", changelogQuote: "`trigger.dev dev` now loads `.env.local` after `.env`.", support: "now loads `.env.local` after `.env`",
      },
    ],
   
    changes: [row("v4-8-11-1", "Improvements", "`trigger.dev dev` now loads `.env.local` after `.env`.", "edits", "The environment variables page lists only .env.", 1)],
    summary: "1 changelog item checked, 1 edit on 1 page.",
  },
  "queue-concurrency-keys": {
    status: "dismissed", analyzedAt: ago(60 * 24 * 15), decidedAt: ago(60 * 24 * 15), note: "Docs already updated in the same release.",
    // An analysis saved before findings had ids or paragraph context.
    findings: [
      {
        pageUrl: `${D}/queue-concurrency`, pageTitle: "Concurrency and queues",
        currentText: "Concurrency keys are shared across all queues in an environment.",
        suggestedText: "Concurrency keys apply per queue.",
        reason: "Keys now apply per queue.", changelogQuote: "Concurrency keys now apply per queue.",
      },
    ],
   
    changes: [{ id: "queue-concurrency-keys-1", section: "Changes", text: "Concurrency keys now apply per queue.", findings: 1, dropped: 0 }],
    summary: "1 changes checked, 1 edit proposed.",
  },
  "v4-8-10": {
    status: "failed", analyzedAt: ago(60 * 24 * 20), findings: [],
    changes: [
      row("v4-8-10-1", "Improvements", "`batchTrigger` accepts up to 1,000 items per call.", "failed", "The analysis run for this item failed. Re-analyze the entry to retry."),
      row("v4-8-10-2", "Improvements", "Batch results come back in input order.", "no_change", "Read the batch triggering page; it does not state an order, so it stays correct.", 0),
    ],
    summary: "1 of 2 changelog items failed to run. The other item needs no docs change, but the entry stays open until every item is checked.",
  },
  "schedules-timezones": {
    // A decision was sent but the run never wrote its final state: the UI should call it stalled and offer Re-analyze.
    status: "deciding", decidingAt: ago(25), approvalTokenId: "waitpoint_demo_tz", analyzedAt: ago(60 * 30),
    decisions: { "schedules-timezones-1-e1": "approved" },
    findings: [
      {
        id: "schedules-timezones-1-e1", changeId: "schedules-timezones-1", pageUrl: `${D}/tasks/scheduled`, pageTitle: "Scheduled tasks", heading: "Declarative schedules",
        contextBefore: "", currentText: "Declarative schedules always run in **UTC**.",
        suggestedText: "Declarative schedules run in **UTC** unless you set a `timezone`.", contextAfter: "",
        reason: "Declarative schedules now accept an IANA timezone.", changelogQuote: "Declarative schedules accept an IANA `timezone`.", support: "accept an IANA `timezone`",
      },
    ],
   
    changes: [row("schedules-timezones-1", "Changes", "Declarative schedules accept an IANA `timezone`.", "edits", "The scheduled tasks page says schedules always run in UTC.", 1)],
    summary: "1 changelog item checked, 1 edit on 1 page.",
  },
};

for (const [slug, a] of Object.entries(analyses)) {
  const entry = entries.find((x) => x.slug === slug)!;
  writeFileSync(join(dir, "analysis", `${slug}.json`), JSON.stringify({ entry, ...a }, null, 2));
}
writeFileSync(join(dir, "changelog.json"), JSON.stringify(entries, null, 2));
writeFileSync(join(dir, "state.json"), JSON.stringify({ entries: {} }, null, 2));
console.log(`Wrote ${entries.length} entries and ${Object.keys(analyses).length} analyses to ${dir}`);
