import { docsHost, docsPrefix, escapeRegex, productName, siteDomain } from "./config";

export function normalizeUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    u.protocol = "https:";
    u.hash = "";
    u.search = "";
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "");
    return `${u.protocol}//${u.hostname}${path}`;
  } catch {
    return null;
  }
}

export function isDocsUrl(raw: string): boolean {
  const n = normalizeUrl(raw);
  if (!n) return false;
  const u = new URL(n);
  if (u.hostname !== docsHost()) return false;
  const prefix = docsPrefix();
  return !prefix || u.pathname === prefix || u.pathname.startsWith(`${prefix}/`);
}

export function cleanBullet(s: string): string {
  return s
    .replace(/\\`/g, "`")
    .replace(/\\([_*\[\]()#.!<>-])/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s*\((?:#\d+(?:,\s*)?)+\)/g, "")
    .replace(/\s*\(?\b(?:thanks|by)\s+@[\w-]+\)?\.?$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractTerms(text: string): string[] {
  const out: string[] = [];
  const add = (t: string) => {
    const v = t.trim().replace(/[.,;:]+$/, "");
    if (v.length >= 3 && v.length <= 60 && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  for (const m of text.matchAll(/`([^`]+)`/g)) add(m[1]);
  const prose = text.replace(/`[^`]+`/g, " ");
  for (const m of prose.matchAll(/(?:^|\s)(--[a-z][\w-]*)/g)) add(m[1]);
  for (const m of prose.matchAll(/\b([a-z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)+)(?:\(\))?/g)) {
    if (!/^(e\.g|i\.e|etc)\b/i.test(m[1]) && !/\.(com|dev|io|md|js|ts)$/i.test(m[1])) add(m[1]);
  }
  for (const m of prose.matchAll(/\b([a-z]+[A-Z][a-zA-Z0-9]*)\b/g)) add(m[1]);
  for (const m of prose.matchAll(/\b([A-Z][A-Z0-9]*_[A-Z0-9_]+)\b/g)) add(m[1]);
  return out;
}

export function buildQueries(planned: string[], terms: string[], max = 4): string[] {
  const out: string[] = [];
  const seen = (q: string) => out.some((o) => o.toLowerCase().includes(q.toLowerCase()));
  const noise = [...new Set([siteDomain(), docsHost(), productName(), "docs?"])]
    .filter(Boolean)
    .map((s) => (s === "docs?" ? "\\bdocs?\\b" : `\\b${escapeRegex(s)}\\b`));
  const stripNoise = new RegExp(noise.join("|"), "gi");
  for (const q of planned) {
    const v = q.replace(/\bsite:\S+/g, "").replace(stripNoise, "").replace(/\s+/g, " ").trim();
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  const term = terms.find((t) => !seen(t));
  return term ? [...out.slice(0, max - 1), term] : out.slice(0, max);
}

type Projection = { s: string; pos: number[] };

function skipRanges(src: string): boolean[] {
  const skip = new Array<boolean>(src.length).fill(false);
  const mark = (re: RegExp) => {
    for (const m of src.matchAll(re)) for (let i = m.index!; i < m.index! + m[0].length; i++) skip[i] = true;
  };
  mark(/!\[[^\]]*\]\([^)]*\)/g);
  mark(/\]\([^)\s]*(?:\s+"[^"]*")?\)/g);
  mark(/<\/?[a-zA-Z][^>]*>/g);
  return skip;
}

function projectWs(src: string): Projection {
  let s = "";
  const pos: number[] = [];
  for (let i = 0; i < src.length; i++) {
    if (/\s/.test(src[i])) {
      if (s.endsWith(" ") || s.length === 0) continue;
      s += " ";
    } else s += src[i];
    pos.push(i);
  }
  return { s, pos };
}

function projectLoose(src: string): Projection {
  const skip = skipRanges(src);
  let s = "";
  const pos: number[] = [];
  for (let i = 0; i < src.length; i++) {
    if (skip[i]) continue;
    const c = src[i].toLowerCase();
    if (/[\p{L}\p{N}]/u.test(c)) {
      s += c;
      pos.push(i);
    }
  }
  return { s, pos };
}

export const looseText = (s: string) => projectLoose(s).s;
export const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

export type QuoteMatch = {
  exact: boolean;
  text: string;
  start: number;
  end: number;
  heading: string;
  before: string;
  after: string;
  issue?: "in_code" | "fragment";
};

export function codeFenceRanges(page: string): [number, number][] {
  const out: [number, number][] = [];
  const re = /^[ \t]*(`{3,}|~{3,})[^\n]*$/gm;
  let open: { at: number; fence: string } | null = null;
  for (const m of page.matchAll(re)) {
    if (!open) open = { at: m.index!, fence: m[1] };
    else if (m[1][0] === open.fence[0] && m[1].length >= open.fence.length) {
      out.push([open.at, m.index! + m[0].length]);
      open = null;
    }
  }
  if (open) out.push([open.at, page.length]);
  return out;
}

export function atBoundaries(page: string, start: number, end: number): boolean {
  const lineStart = page.lastIndexOf("\n", start - 1) + 1;
  let lineEnd = page.indexOf("\n", end);
  if (lineEnd < 0) lineEnd = page.length;
  const before = page.slice(lineStart, start);
  const after = page.slice(end, lineEnd);
  const startOk =
    /^\s*(?:(?:[-*+]|\d+[.)]|>|#{1,6})\s+)*[`*_\[(]*$/.test(before) || /[.!?:;]["')\]*_`]*\s+[`*_\[(]*$/.test(before) || /\|\s*[`*_\[]*$/.test(before) || /<[A-Za-z][^>]*>\s*[`*_\[]*$/.test(before);
  const text = page.slice(start, end);
  const endOk = /[.!?:;]["')\]*_`]*$/.test(text) || /^[`*_\])]*(?:\([^)\s]*\))?[`*_]*\s*(?:[.!?:;]|\||<\/?[A-Za-z]|$)/.test(after);
  return startOk && endOk;
}

export function locateQuote(page: string, quote: string): QuoteMatch | null {
  const q = collapse(quote);
  if (!q) return null;
  const fences = codeFenceRanges(page);
  const spans: { start: number; end: number; exact: boolean }[] = [];

  const ws = projectWs(page);
  for (let k = ws.s.indexOf(q); k >= 0; k = ws.s.indexOf(q, k + 1)) {
    spans.push({ start: ws.pos[k], end: ws.pos[k + q.length - 1] + 1, exact: true });
  }
  if (!spans.length) {
    const lp = projectLoose(page);
    const lq = projectLoose(q).s;
    if (lq.length < 12) return null;
    for (let j = lp.s.indexOf(lq); j >= 0; j = lp.s.indexOf(lq, j + 1)) {
      let start = lp.pos[j];
      let end = lp.pos[j + lq.length - 1] + 1;
      // Widen to the markup that wraps the first and last words, and to a link target the span ends inside.
      while (start > 0 && /[`*_\[]/.test(page[start - 1])) start--;
      for (;;) {
        const tail = page.slice(end).match(/^(?:[`*_]+|\]\([^)\s]*\))/);
        if (!tail) break;
        end += tail[0].length;
      }
      const lastQ = q[q.length - 1];
      if (/[.!?:;,)]/.test(lastQ) && page[end] === lastQ) end++;
      spans.push({ start, end, exact: false });
    }
  }
  if (!spans.length) return null;

  // Prefer a match in prose that starts and ends where a sentence, list item or table cell does.
  const judged = spans.map((sp) => ({
    ...sp,
    issue: fences.some(([a, b]) => sp.start >= a && sp.start < b) ? ("in_code" as const) : !atBoundaries(page, sp.start, sp.end) ? ("fragment" as const) : undefined,
  }));
  // With no clean match, report the prose match's problem (a fragment) before a code-block match.
  const pick = judged.find((j) => !j.issue) ?? judged.find((j) => j.issue !== "in_code") ?? judged[0];
  const { start, end, exact } = pick;

  const blockStart = Math.max(page.lastIndexOf("\n\n", start), page.lastIndexOf("\n#", start), -1) + 1;
  let blockEnd = page.indexOf("\n\n", end);
  if (blockEnd < 0) blockEnd = page.length;
  const clip = (s: string, fromEnd: boolean) => {
    const c = collapse(s.replace(/^#{1,6}\s.*$/gm, ""));
    if (c.length <= 220) return c;
    return fromEnd ? `…${c.slice(-220).replace(/^\S*\s/, "")}` : `${c.slice(0, 220).replace(/\s\S*$/, "")}…`;
  };
  const headings = [...page.slice(0, start).matchAll(/^#{1,6}\s+(.+)$/gm)];
  const heading = headings.length ? collapse(headings[headings.length - 1][1].replace(/[#*`]/g, "")) : "";

  return {
    exact,
    ...(pick.issue ? { issue: pick.issue } : {}),
    text: page.slice(start, end),
    start,
    end,
    heading,
    before: clip(page.slice(blockStart, start), true),
    after: clip(page.slice(end, blockEnd), false),
  };
}

export function sectionAt(page: string, offset: number, max = 3000): string {
  const heads = [...page.matchAll(/^(#{1,6})\s.*$/gm)].map((m) => ({ i: m.index!, level: m[1].length }));
  const own = heads.filter((h) => h.i <= offset).pop();
  const from = own?.i ?? 0;
  const next = heads.find((h) => h.i > offset && (!own || h.level <= own.level));
  const to = next?.i ?? page.length;
  const s = page.slice(from, to);
  if (s.length <= max) return s;
  const rel = offset - from;
  const lo = Math.max(0, Math.min(rel - max / 2, s.length - max));
  return s.slice(lo, lo + max);
}

export type DiffOp = { op: "eq" | "del" | "ins"; text: string };

const tokens = (s: string) => s.match(/[\p{L}\p{N}_`*'$@/-]+(?:[.:][\p{L}\p{N}_`*$/-]+)*(?:\(\))?|\s+|[^\s]/gu) ?? [];

const FUNCTION_WORDS = new Set("a an the and or of to in on at is are be by for with as it its that this".split(" "));
const weight = (t: string) => (!/[\p{L}\p{N}]/u.test(t) ? 1 : FUNCTION_WORDS.has(t.toLowerCase()) ? 2 : 4);

export function wordDiff(a: string, b: string): DiffOp[] {
  const A = tokens(a);
  const B = tokens(b);
  const n = A.length;
  const m = B.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const keep = (i: number, j: number) => (A[i] === B[j] ? L[i + 1][j + 1] + weight(A[i]) : -1);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) L[i][j] = Math.max(keep(i, j), L[i + 1][j], L[i][j + 1]);
  const ops: DiffOp[] = [];
  const push = (op: DiffOp["op"], text: string) => {
    const last = ops[ops.length - 1];
    if (last && last.op === op) last.text += text;
    else ops.push({ op, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (keep(i, j) === L[i][j]) { push("eq", A[i]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) push("del", A[i++]);
    else push("ins", B[j++]);
  }
  while (i < n) push("del", A[i++]);
  while (j < m) push("ins", B[j++]);
  return coalesce(ops);
}

function coalesce(ops: DiffOp[]): DiffOp[] {
  const out: DiffOp[] = [];
  let k = 0;
  while (k < ops.length) {
    if (ops[k].op === "eq") { out.push(ops[k++]); continue; }
    let del = "";
    let ins = "";
    let end = k;
    for (let x = k; x < ops.length; x++) {
      const o = ops[x];
      if (o.op === "del") del += o.text;
      else if (o.op === "ins") ins += o.text;
      else if (/^\s+$/.test(o.text) && x + 1 < ops.length && ops[x + 1].op !== "eq") { del += o.text; ins += o.text; }
      else break;
      end = x + 1;
    }
    if (del) out.push({ op: "del", text: del });
    if (ins) out.push({ op: "ins", text: ins });
    k = end;
  }
  return out;
}

const words = (s: string) => s.split(/\s+/).filter(Boolean);

export const sentences = (s: string) => s.split(/(?<=[.!?][*_`)"']*)\s+(?=[A-Z`*_\[<])/).filter((x) => x.trim());
export const longestSentence = (s: string) => Math.max(0, ...sentences(s).map((x) => words(x).length));
const MAX_SENTENCE_GROWTH = 5;
const MAX_ADDED_CHARS = 150;

export type EditCheck = { ok: true; changedWords: number } | { ok: false; reason: string };

export function checkEdit(current: string, suggested: string): EditCheck {
  const c = collapse(current);
  const s = collapse(suggested);
  if (c.length < 12) return { ok: false, reason: "currentText is too short to be a docs sentence. Quote the whole sentence." };
  if (c.length > 700) return { ok: false, reason: "currentText is longer than one sentence or list item. Quote only the sentence that is wrong." };
  if (c === s) return { ok: false, reason: "suggestedText is identical to currentText. If nothing needs to change, mark the page unaffected." };
  if (looseText(c) === looseText(s)) {
    return { ok: false, reason: "The edit only changes punctuation, case or formatting. Cosmetic edits are out of scope; report only factual changes." };
  }
  if (/[.!?:][*_`)"']*$/.test(c) && s.startsWith(`${c} `)) {
    const extra = s.slice(c.length).trim();
    if (extra.length > MAX_ADDED_CHARS) {
      return { ok: false, reason: `The added text is ${extra.length} chars (limit ${MAX_ADDED_CHARS}). State the new fact in one short sentence.` };
    }
    return { ok: true, changedWords: words(extra).length };
  }
  const max = Math.max(Math.ceil(c.length * 1.4), c.length + 60);
  if (s.length > max) return { ok: false, reason: `suggestedText is too long (${s.length} chars, limit ${max}). Change only the wrong words, or keep the sentence and add one short sentence after it.` };
  if (sentences(s).length > sentences(c).length) {
    return {
      ok: false,
      reason: "The edit adds a sentence but also changes the original. Either keep currentText word for word and add the new sentence after it, or replace the wrong words in place.",
    };
  }
  const grew = longestSentence(s) - longestSentence(c);
  if (grew > MAX_SENTENCE_GROWTH) {
    return {
      ok: false,
      reason: `The edit makes a sentence ${grew} words longer, which bolts the new fact onto the old sentence. Keep the original sentence if it is still true and put the new fact in its own short sentence.`,
    };
  }
  const ops = wordDiff(c, s);
  const removed = ops.filter((o) => o.op === "del").reduce((n, o) => n + words(o.text).length, 0);
  const added = ops.filter((o) => o.op === "ins").reduce((n, o) => n + words(o.text).length, 0);
  const total = words(c).length;
  if (total >= 6 && removed > Math.max(4, total * 0.5)) {
    return { ok: false, reason: `The edit rewrites ${removed} of ${total} words. Keep the sentence and change only the words the changelog item makes wrong.` };
  }
  return { ok: true, changedWords: Math.max(removed, added) };
}

export function containsLoose(text: string, phrase: string): boolean {
  const p = looseText(phrase);
  return p.length >= 3 && looseText(text).includes(p);
}

export function dedupeFindings<T extends { pageUrl: string; currentText: string }>(findings: T[]): T[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = `${normalizeUrl(f.pageUrl) ?? f.pageUrl}\n${looseText(f.currentText)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

