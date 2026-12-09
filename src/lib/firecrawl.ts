import { readCache, sha, spend, writeCache } from "./cache";
import { docsSiteFilter, docsUrl, escapeRegex, productName } from "./config";
import { isDocsUrl, normalizeUrl } from "./text";

const API = "https://api.firecrawl.dev/v2";

function key() {
  const k = process.env.FIRECRAWL_API_KEY;
  if (!k) throw new Error("FIRECRAWL_API_KEY is not set");
  return k;
}

async function call<T>(path: string, body: unknown, attempt = 1): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const raw = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(raw);
  } catch {
    // non-JSON response
  }
  // A rate limit waits as long as Firecrawl asks and retries up to three times; a server error retries once.
  if ((res.status === 429 && attempt < 4) || (res.status >= 500 && attempt < 2)) {
    await new Promise((r) => setTimeout(r, res.status === 429 ? retryAfterMs(res, raw) : 2000));
    return call<T>(path, body, attempt + 1);
  }
  if (!res.ok || !json || json.success === false) {
    throw new Error(`Firecrawl ${path} failed: ${res.status} ${json?.error ?? raw.slice(0, 200)}`);
  }
  return json as T;
}

export const isNotFound = (e: unknown) => /failed: 404\b/.test(String((e as any)?.message ?? e));

/** How long Firecrawl asks us to wait: the Retry-After header, or "retry after 23s" in the error text. At most 60s. */
export function retryAfterMs(res: { headers: { get(name: string): string | null } }, raw: string): number {
  const secs = Number(res.headers.get("retry-after") ?? raw.match(/retry after (\d+)s/i)?.[1] ?? 20);
  return Math.min(60, Number.isFinite(secs) ? secs : 20) * 1000;
}

const DAY = 86_400_000;
type Page = { url: string; hash: string; markdown: string; fetchedAt: number };
type Index = Record<string, { title: string; text: string }>;

const words = (t: string) => t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
const canon = (url: string) => (normalizeUrl(url) ?? url).replace(/\.md$/, "");
const pageKey = (url: string) => sha(canon(url));

function addToIndex(url: string, title: string, text: string) {
  const u = normalizeUrl(url)?.replace(/\.md$/, "");
  if (!u || !isDocsUrl(u)) return;
  const idx = readCache<Index>("index", "docs") ?? {};
  idx[u] = { title: title || idx[u]?.title || u, text: (text || idx[u]?.text || "").slice(0, 1500) };
  writeCache("index", "docs", idx);
}

export async function scrapeMarkdown(url: string, opts: { ttlDays?: number } = {}): Promise<string> {
  const ttl = (opts.ttlDays ?? 7) * DAY;
  const key = pageKey(url);
  const saved = readCache<Page>("pages", key);
  if (saved && Date.now() - saved.fetchedAt < ttl) {
    spend("scrape", true);
    return saved.markdown;
  }
  const json = await call<{ data: { markdown?: string } }>("/scrape", { url, formats: ["markdown"], onlyMainContent: true, maxAge: 0 });
  const markdown = json.data.markdown ?? "";
  spend("scrape", false);
  if (markdown) {
    writeCache("pages", key, { url, hash: sha(markdown), markdown, fetchedAt: Date.now() } satisfies Page);
    if (isDocsUrl(url)) addToIndex(url, markdown.match(/^#\s+(.+)$/m)?.[1] ?? "", markdown.replace(/\s+/g, " "));
  }
  return markdown;
}

export type SearchHit = { url: string; title: string; description: string };

export async function searchDocs(query: string, limit = 6): Promise<SearchHit[]> {
  const q = words(query);
  const idx = readCache<Index>("index", "docs") ?? {};
  const local = Object.entries(idx)
    .map(([url, v]) => {
      const body = new Set(words(`${url} ${v.title} ${v.text}`));
      const head = new Set(words(`${url} ${v.title}`));
      const score = q.reduce((n, w) => n + (body.has(w) ? 1 : 0) + (head.has(w) ? 1 : 0), 0);
      return { url, title: v.title, description: v.text.slice(0, 200), score };
    })
    .filter((x) => x.score >= Math.max(2, q.length))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  if (local.length >= 3) {
    spend("search", true);
    return local.map(({ url, title, description }) => ({ url, title, description }));
  }
  const site = docsSiteFilter();
  const qkey = sha(`${site}|${[...q].sort().join(" ")}`);
  const saved = readCache<SearchHit[]>("searches", qkey);
  if (saved) {
    spend("search", true);
    return saved;
  }
  const json = await call<{ data: { web?: Array<{ url: string; title?: string; description?: string }> } }>("/search", {
    query: `site:${site} ${query}`,
    limit,
  });
  spend("search", false);
  const titleSuffix = new RegExp(`\\s*[|–-]\\s*${escapeRegex(productName())}.*$`, "i");
  const seen = new Set<string>();
  const out: SearchHit[] = [];
  for (const r of json.data.web ?? []) {
    const url = normalizeUrl(r.url);
    if (!url || !isDocsUrl(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: (r.title ?? "").replace(titleSuffix, "").trim() || url, description: r.description ?? "" });
  }
  writeCache("searches", qkey, out);
  for (const h of out) addToIndex(h.url, h.title, h.description);
  return out;
}

export async function mapDocs(search: string, limit = 10): Promise<string[]> {
  const base = docsUrl();
  const mkey = sha(`${base}|${words(search).sort().join(" ")}`);
  const saved = readCache<string[]>("maps", mkey);
  if (saved) {
    spend("map", true);
    return saved;
  }
  const json = await call<{ links: Array<string | { url: string }> }>("/map", { url: base, search, limit });
  const urls = json.links.map((l) => normalizeUrl(typeof l === "string" ? l : l.url)).filter((u): u is string => !!u && isDocsUrl(u));
  spend("map", false);
  const result = [...new Set(urls)];
  writeCache("maps", mkey, result);
  return result;
}

export async function startBatchScrape(url: string, webhookUrl: string): Promise<string> {
  const json = await call<{ id: string }>("/batch/scrape", {
    urls: [url],
    formats: ["markdown"],
    onlyMainContent: true,
    maxAge: 0,
    webhook: { url: webhookUrl, events: ["page"] },
  });
  spend("scrape", false);
  return json.id;
}
