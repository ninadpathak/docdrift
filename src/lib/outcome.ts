export type EntryStatus = "failed" | "no_docs_impact" | "awaiting_review";

export function entryOutcome(total: number, failed: number, edits: number, pages: number) {
  const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const ok = total - failed;
  let status: EntryStatus;
  let summary: string;
  if (edits > 0) {
    status = "awaiting_review";
    summary = `${s(total, "changelog item")} checked, ${s(edits, "edit")} on ${s(pages, "page")}.${failed ? ` ${s(failed, "item")} failed and can be retried with Re-analyze.` : ""}`;
  } else if (failed > 0) {
    status = "failed";
    summary = failed === total
      ? `All ${s(total, "changelog item")} failed to run, so nothing was checked.`
      : `${failed} of ${s(total, "changelog item")} failed to run. ${ok === 1 ? "The other item needs" : `The other ${ok} need`} no docs change, but the entry stays open until every item is checked.`;
  } else {
    status = "no_docs_impact";
    summary = `${s(total, "changelog item")} checked, no docs edits needed.`;
  }
  return { status, summary, markAnalyzed: failed === 0 || edits > 0 };
}

export const STALL_MS = { queued: 70 * 60_000, analyzing: 70 * 60_000, deciding: 5 * 60_000 } as const;

export function isStalled(a: { status?: string; analyzedAt?: string; decidingAt?: string } | null, now = Date.now()): boolean {
  if (!a?.status || !(a.status in STALL_MS)) return false;
  const since = Date.parse((a.status === "deciding" ? a.decidingAt : a.analyzedAt) ?? "");
  return Number.isFinite(since) && now - since > STALL_MS[a.status as keyof typeof STALL_MS];
}
