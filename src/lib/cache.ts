import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "./state";

const ROOT = () => join(OUT, "cache");
export const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

function writeJson(file: string, data: unknown) {
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, file);
}

export function readCache<T>(kind: string, key: string): T | undefined {
  const f = join(ROOT(), kind, `${key}.json`);
  if (!existsSync(f)) return undefined;
  try {
    return JSON.parse(readFileSync(f, "utf8")) as T;
  } catch {
    return undefined;
  }
}

export function writeCache(kind: string, key: string, value: unknown) {
  writeJson(join(ROOT(), kind, `${key}.json`), value);
}

export function spend(kind: "scrape" | "search" | "map", cached: boolean) {
  const f = join(ROOT(), "credits.json");
  let t = { credits: 0, saved: 0, calls: {} as Record<string, number> };
  try {
    if (existsSync(f)) t = JSON.parse(readFileSync(f, "utf8"));
  } catch {
    // start a fresh count
  }
  const cost = kind === "search" ? 2 : 1;
  if (cached) t.saved += cost;
  else t.credits += cost;
  const k = `${kind}${cached ? "_cached" : ""}`;
  t.calls[k] = (t.calls[k] ?? 0) + 1;
  writeJson(f, t);
}
