import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangelogEntry } from "./changelog";

type State = {
  entries: Record<string, { hash: string; analyzedAt: string }>;
  queued?: Record<string, string>;
};

export const OUT = process.env.DOCDRIFT_OUT ?? "out";
const FILE = () => join(OUT, "state.json");
const QUEUE_HOLD_MS = 2 * 60 * 60 * 1000;

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
export const entryHash = (e: ChangelogEntry) => sha(`${e.title}\n${e.date}\n${e.summary}`);

function writeJson(file: string, data: unknown) {
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, file);
}

export const hasState = () => existsSync(FILE());

export function loadState(): State {
  return existsSync(FILE()) ? JSON.parse(readFileSync(FILE(), "utf8")) : { entries: {} };
}
const saveState = (s: State) => writeJson(FILE(), s);

export function planCheck(entries: ChangelogEntry[], max = 5, now = Date.now()) {
  const state = loadState();
  const queuedRecently = (slug: string) => {
    const at = state.queued?.[slug];
    return !!at && now - Date.parse(at) < QUEUE_HOLD_MS;
  };
  // Each release is analyzed once, by slug. Later edits to a recorded entry are ignored; a failed analysis is not recorded, so it is retried.
  const pending = entries.filter((e) => !state.entries[e.slug] && !queuedRecently(e.slug));
  const fresh = pending.slice(0, max);
  return { unchanged: fresh.length === 0, fresh, skipped: entries.length - fresh.length };
}

export function markQueued(entries: ChangelogEntry[], now = Date.now()) {
  const state = loadState();
  state.queued ??= {};
  for (const e of entries) state.queued[e.slug] = new Date(now).toISOString();
  saveState(state);
}

export function markAnalyzed(e: ChangelogEntry) {
  const state = loadState();
  state.entries[e.slug] = { hash: entryHash(e), analyzedAt: new Date().toISOString() };
  if (state.queued) delete state.queued[e.slug];
  saveState(state);
}

export function baseline(entries: ChangelogEntry[]) {
  const state = loadState();
  for (const e of entries) state.entries[e.slug] ??= { hash: entryHash(e), analyzedAt: "baseline" };
  saveState(state);
}

const SLUG = /^[\w-]+$/;
const analysisFile = (slug: string) => {
  if (!SLUG.test(slug)) throw new Error(`Bad slug: ${slug}`);
  return join(OUT, "analysis", `${slug}.json`);
};

export function readAnalysis(slug: string): any | null {
  const f = analysisFile(slug);
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
}

export function writeAnalysis(slug: string, data: unknown) {
  writeJson(analysisFile(slug), data);
}

export function readChangelog(): ChangelogEntry[] | null {
  const f = join(OUT, "changelog.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
}

export function writeChangelog(entries: ChangelogEntry[]) {
  writeJson(join(OUT, "changelog.json"), entries);
}
