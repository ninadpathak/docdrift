import { OpenTelemetry } from "@ai-sdk/otel";
import { logger, metadata, schedules, task, wait, webhook } from "@trigger.dev/sdk";
import { registerTelemetry } from "ai";
import { analyzeChange, type Finding } from "../lib/agent";
import { changelogFromEvent, fetchChanges, fetchChangelog, type Change, type ChangelogEntry } from "../lib/changelog";
import { baseline, hasState, markAnalyzed, markQueued, planCheck, readAnalysis, writeAnalysis, writeChangelog } from "../lib/state";
import { entryOutcome } from "../lib/outcome";
import { dedupeFindings } from "../lib/text";
import { firecrawl } from "./endpoints";

// Register OTel so AI SDK 7 emits spans into Trigger.dev traces.
registerTelemetry(new OpenTelemetry());

export type Decision = { approved: boolean; note?: string; decisions?: Record<string, "approved" | "dismissed"> };

export type ChangeRow = Change & {
  outcome: "edits" | "no_change" | "failed";
  note: string;
  findings: number;
  dropped: number;
  rejected?: { pageUrl: string; currentText?: string; why: string }[];
};

export const analyzeOneChange = task({
  id: "analyze-change",
  queue: { concurrencyLimit: 5 },
  maxDuration: 600,
  retry: { maxAttempts: 2 },
  run: async (p: { entry: ChangelogEntry; change: Change }) => analyzeChange(p.entry, p.change),
});

export const analyzeChangelogEntry = task({
  id: "analyze-changelog-entry",
  maxDuration: 3600,
  run: async (entry: ChangelogEntry, { ctx }) => {
    const runId = ctx.run.id;
    const startedAt = new Date().toISOString();
    metadata.set("status", "analyzing").set("entry", entry);
    writeAnalysis(entry.slug, { entry, findings: [], changes: [], status: "analyzing", runId, summary: "", analyzedAt: startedAt });

    const changes = await fetchChanges(entry);
    metadata.set("changes", changes.length);
    logger.info("Split entry into changes", { count: changes.length });
    if (changes.length === 0) {
      markAnalyzed(entry);
      writeAnalysis(entry.slug, {
        entry, findings: [], changes: [], status: "failed", runId, analyzedAt: new Date().toISOString(),
        summary: "No changelog items were found on the entry page, so nothing was checked. Open the entry to confirm it has content.",
      });
      return { status: "failed" as const };
    }

    const batch = await analyzeOneChange.batchTriggerAndWait(changes.map((change) => ({ payload: { entry, change }, options: { ttl: "2h" } })));
    const all: Finding[] = [];
    const rows: ChangeRow[] = [];
    batch.runs.forEach((r, k) => {
      const c = changes[k];
      if (!r.ok) {
        rows.push({ ...c, outcome: "failed", note: "The analysis run for this item failed. Re-analyze the entry to retry.", findings: 0, dropped: 0 });
        return;
      }
      const o = r.output;
      all.push(...o.findings);
      rows.push({ ...c, outcome: o.outcome, note: o.note, findings: o.findings.length, dropped: o.dropped.length, rejected: o.dropped });
    });
    const findings = dedupeFindings(all);
    const flagged = new Set(findings.map((f) => f.pageUrl));
    const failed = rows.filter((r) => r.outcome === "failed").length;
    const pages = flagged.size;
    const outcome = entryOutcome(changes.length, failed, findings.length, pages);
    const analysis = { entry, findings, changes: rows, runId, summary: outcome.summary, analyzedAt: new Date().toISOString() };
    if (outcome.markAnalyzed) markAnalyzed(entry);
    metadata.set("findings", findings.length);
    logger.info("Analysis done", { findings: findings.length, failed });

    if (outcome.status !== "awaiting_review") {
      writeAnalysis(entry.slug, { ...analysis, status: outcome.status });
      metadata.set("status", outcome.status);
      return { status: outcome.status };
    }

    const token = await wait.createToken({ timeout: "7d", tags: ["docs-review", entry.slug] });
    metadata.set("status", "awaiting_review").set("approvalTokenId", token.id);
    writeAnalysis(entry.slug, { ...analysis, status: "awaiting_review", approvalTokenId: token.id });

    const result = await wait.forToken<Decision>(token);
    const current = readAnalysis(entry.slug);
    if (current?.approvalTokenId !== token.id) return { status: "superseded" as const };
    // The review server records the decision itself; keep it rather than overwrite it.
    if (current.decidedAt) {
      metadata.set("status", current.status);
      return { status: current.status, findings: findings.length };
    }

    const decision: Decision = result.ok ? result.output : { approved: false, note: "Review window expired" };
    const decisions = Object.fromEntries(
      findings.map((f) => [f.id ?? "", decision.decisions?.[f.id ?? ""] ?? (decision.approved ? "approved" : "dismissed")]),
    );
    const approved = Object.values(decisions).filter((d) => d === "approved").length;
    const status = approved === 0 ? "dismissed" : approved === findings.length ? "approved" : "partially_approved";
    writeAnalysis(entry.slug, { ...analysis, status, decisions, decidedAt: new Date().toISOString(), note: decision.note });
    metadata.set("status", status);
    return { status, approved, findings: findings.length };
  },
});

async function runCheck(entries?: ChangelogEntry[]) {
  entries ??= await fetchChangelog();
  writeChangelog(entries);
  if (!hasState()) {
    baseline(entries);
    logger.info("No saved state: recorded baseline", { entries: entries.length });
    return { scraped: entries.length, unchanged: true, queued: [] as string[], skipped: entries.length };
  }
  const plan = planCheck(entries);
  logger.info("Changelog check", { scraped: entries.length, unchanged: plan.unchanged, new: plan.fresh.map((e) => e.slug) });
  if (plan.fresh.length) {
    markQueued(plan.fresh);
    await analyzeChangelogEntry.batchTrigger(plan.fresh.map((payload) => ({ payload })));
  }
  return { scraped: entries.length, unchanged: plan.unchanged, queued: plan.fresh.map((e) => e.slug), skipped: plan.skipped };
}

export const checkForChanges = task({ id: "check-for-changes", run: async () => runCheck() });

export const dailyChangelogCheck = schedules.task({
  id: "daily-changelog-check",
  cron: "0 6 * * *",
  run: async () => runCheck(),
});

export const onChangelogScraped = webhook({
  id: "firecrawl-changelog-scraped",
  endpoint: firecrawl,
  filter: "event.type == 'batch_scrape.page'",
  onEvent: async ({ event }) => {
    const entries = changelogFromEvent(event);
    if (!entries?.length) {
      logger.warn("Firecrawl event has no changelog entries", { job: event.id, success: event.success, error: event.error });
      return;
    }
    const result = await runCheck(entries);
    metadata.set("firecrawlJob", event.id).set("queued", result.queued);
  },
});
