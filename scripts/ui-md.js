
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const CODE = 1, BOLD = 2, LINK = 4;
const WRAP = { c: ["<span class=\"c\">", "</span>"], s: ["<span class=\"s\">", "</span>"], del: ["<del>", "</del>"], ins: ["<ins>", "</ins>"], mark: ["<mark>", "</mark>"] };

export function renderInline(segments) {
  const text = segments.map((s) => s.text).join("");
  const n = text.length;
  const cls = new Array(n);
  let k = 0;
  for (const s of segments) for (let i = 0; i < s.text.length; i++) cls[k++] = s.cls || "";

  // Whitespace at the edges of a del/ins run stays outside the highlight.
  for (let i = 0; i < n; ) {
    if (cls[i] !== "del" && cls[i] !== "ins") { i++; continue; }
    let j = i;
    while (j < n && cls[j] === cls[i]) j++;
    const outside = i > 0 ? cls[i - 1] : j < n ? cls[j] : "";
    for (let a = i; a < j && /\s/.test(text[a]); a++) cls[a] = outside;
    for (let b = j - 1; b >= i && /\s/.test(text[b]); b--) cls[b] = outside;
    i = j;
  }

  const hidden = new Array(n).fill(false);
  const style = new Array(n).fill(0);
  const free = (a, b) => { for (let i = a; i < b; i++) if (style[i] & CODE || hidden[i]) return false; return true; };
  const apply = (open, start, inner, close, bit) => {
    for (let i = start; i < start + open; i++) hidden[i] = true;
    for (let i = start + open; i < start + open + inner; i++) style[i] |= bit;
    for (let i = start + open + inner; i < start + open + inner + close; i++) hidden[i] = true;
  };
  for (const m of text.matchAll(/`([^`\n]+)`/g)) apply(1, m.index, m[1].length, 1, CODE);
  for (const m of text.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    if (free(m.index, m.index + 1) && free(m.index + 1 + m[1].length, m.index + m[0].length)) apply(1, m.index, m[1].length, m[0].length - 1 - m[1].length, LINK);
  }
  for (const m of text.matchAll(/(\*\*|__)(?=\S)([^\n]+?\S)\1/g)) {
    const a = m.index, b = a + m[0].length;
    if (free(a, a + 2) && free(b - 2, b)) apply(2, a, m[2].length, 2, BOLD);
  }

  let html = "";
  let i = 0;
  while (i < n) {
    const c = cls[i];
    let j = i;
    while (j < n && cls[j] === c) j++;
    let inner = "";
    for (let a = i; a < j; ) {
      if (hidden[a]) { a++; continue; }
      const st = style[a];
      let b = a;
      let chunk = "";
      while (b < j && (hidden[b] || style[b] === st)) { if (!hidden[b]) chunk += text[b]; b++; }
      let h = esc(chunk);
      if (st & CODE) h = `<code>${h}</code>`;
      if (st & BOLD) h = `<strong>${h}</strong>`;
      if (st & LINK) h = `<span class="ln">${h}</span>`;
      inner += h;
      a = b;
    }
    html += c && WRAP[c] && inner ? WRAP[c][0] + inner + WRAP[c][1] : inner;
    i = j;
  }
  return html;
}
