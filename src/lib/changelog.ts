import { changelogUrl, escapeRegex } from "./config";
import { scrapeMarkdown } from "./firecrawl";
import { cleanBullet, normalizeUrl } from "./text";

export type ChangelogEntry = { slug: string; date: string; title: string; url: string; summary: string };

export type Change = { id: string; section: string; text: string; parent?: string };

const MONTH = /^(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}(, \d{4})?$/;

export async function fetchChangelog(): Promise<ChangelogEntry[]> {
  return parseChangelog(nonEmpty(await scrapeMarkdown(changelogUrl(), { ttlDays: 0 }), changelogUrl()));
}

/** An empty page is a failed read, not a page with nothing on it. Throwing lets the next check retry it. */
function nonEmpty(md: string, url: string) {
  if (!md.trim()) throw new Error(`Firecrawl returned no content for ${url}`);
  return md;
}

export type FirecrawlPageEvent = {
  type: string;
  success: boolean;
  id: string;
  error?: string;
  data?: { markdown?: string; metadata?: { sourceURL?: string; url?: string } }[];
};

export function changelogFromEvent(event: FirecrawlPageEvent, baseUrl = changelogUrl()): ChangelogEntry[] | null {
  if (!event.success) return null;
  const target = normalizeUrl(baseUrl) ?? baseUrl.replace(/\/+$/, "");
  const page = event.data?.find((d) => {
    const raw = d.metadata?.sourceURL ?? d.metadata?.url ?? "";
    const url = normalizeUrl(raw) ?? raw.replace(/\/+$/, "");
    return url === target && !!d.markdown;
  });
  return page ? parseChangelog(page.markdown!, target) : null;
}

export function parseChangelog(md: string, baseUrl = changelogUrl()): ChangelogEntry[] {
  const base = normalizeUrl(baseUrl) ?? baseUrl.replace(/\/+$/, "");
  const parsedBase = new URL(base);
  const basePath = parsedBase.pathname.replace(/\/+$/, "");
  const absPrefix = escapeRegex(base);
  const relPrefix = basePath ? `${escapeRegex(basePath)}/` : "";
  const linkRe = relPrefix
    ? new RegExp(`\\[([^\\]]+)\\]\\(((?:https?:\\/\\/(?:www\\.)?${escapeRegex(parsedBase.hostname)}${escapeRegex(basePath)}|${escapeRegex(basePath)})\\/([^)#?\\s]+))\\)`, "i")
    : new RegExp(`\\[([^\\]]+)\\]\\((${absPrefix}\\/([^)#?\\s]+))\\)`, "i");

  const lines = md.split("\n");
  const entries: ChangelogEntry[] = [];
  let date = "";
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (MONTH.test(l)) {
      date = l;
      continue;
    }
    const m = l.match(linkRe);
    if (!m) continue;
    const slug = m[3].replace(/\/+$/, "");
    if (!slug || slug.includes("/") || entries.some((e) => e.slug === slug)) continue;
    const title = cleanBullet(m[1].replace(/^\*{1,2}|\*{1,2}$/g, "").trim());
    if (!title) continue;
    const url = m[2].startsWith("http") ? (normalizeUrl(m[2]) ?? m[2]) : `${parsedBase.origin}${m[2].replace(/\/+$/, "")}`;
    let summary = "";
    for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
      const s = lines[j].trim();
      if (s && !s.startsWith("[") && !s.startsWith("!") && !MONTH.test(s)) {
        summary = cleanBullet(s);
        break;
      }
    }
    entries.push({ slug, date, title, url, summary });
  }
  return entries;
}

/** Each entry page is scraped once and reused, so re-analyzing an entry costs no Firecrawl credits. */
export async function fetchChanges(entry: ChangelogEntry): Promise<Change[]> {
  return parseChanges(nonEmpty(await scrapeMarkdown(entry.url, { ttlDays: Infinity }), entry.url), entry.slug);
}

const BOILERPLATE = /^(\d+ (improvements?|server changes?|bug fixes?|patch changes?)|These changes are included|Share this article)/i;

// Skip OCR text extracted from changelog screenshots (logs, run IDs, timestamps).
export function isProse(t: string): boolean {
  if (!/[.!?:]["')`*]*$/.test(t)) return false;
  if (/^(ERROR|WARN|WARNING|INFO|DEBUG|TRACE)/.test(t)) return false;
  if (/\brun_[a-z0-9]{6,}/i.test(t) || /\b\d{1,2}:\d{2}:\d{2}\b/.test(t)) return false;
  return true;
}

const STOP = /^(#{1,3}\s+How to upgrade|- \[On this page\]|Share this article)/i;

export function parseChanges(md: string, slug: string): Change[] {
  const out: Change[] = [];
  let section = "Changes";
  let para: string[] = [];
  let open: { indent: number; change: Change } | null = null;
  const parents: { indent: number; text: string }[] = [];

  const push = (text: string, parent?: string) => {
    const change: Change = { id: `${slug}-${out.length + 1}`, section, text };
    if (parent) change.parent = parent;
    out.push(change);
    return change;
  };
  const flushPara = () => {
    const t = cleanBullet(para.join(" "));
    para = [];
    if (t.length >= 60 && !t.startsWith("[") && !BOILERPLATE.test(t) && isProse(t)) push(t);
  };

  for (const raw of md.split("\n")) {
    const l = raw.trim();
    if (STOP.test(l)) break;
    const h = l.match(/^#{1,4}\s+(.*)/);
    if (h) {
      flushPara();
      open = null;
      parents.length = 0;
      section = cleanBullet(h[1]);
      continue;
    }
    const b = raw.match(/^(\s*)[-*+]\s+(.*)/);
    if (b) {
      flushPara();
      const indent = b[1].replace(/\t/g, "  ").length;
      while (parents.length && parents[parents.length - 1].indent >= indent) parents.pop();
      const t = cleanBullet(b[2]);
      const parent = parents[parents.length - 1]?.text;
      parents.push({ indent, text: t });
      open = null;
      if (t.length >= 15 && !BOILERPLATE.test(t)) open = { indent, change: push(t, parent) };
      continue;
    }
    if (!l) {
      flushPara();
      open = null;
      continue;
    }
    // A non-bullet line straight after a bullet (no blank line between) is the bullet wrapping, as in markdown's lazy continuation.
    if (open) {
      open.change.text = cleanBullet(`${open.change.text} ${l}`);
      parents[parents.length - 1].text = open.change.text;
      continue;
    }
    open = null;
    parents.length = 0;
    para.push(l);
  }
  flushPara();
  return out;
}
