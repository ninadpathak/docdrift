const stripSlash = (s: string) => s.trim().replace(/\/+$/, "");

export function siteDomain(): string {
  const raw = process.env.DOCDRIFT_SITE_DOMAIN?.trim();
  if (!raw) return "trigger.dev";
  return raw.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/.*$/, "").toLowerCase();
}

export function productName(): string {
  const custom = process.env.DOCDRIFT_PRODUCT_NAME?.trim();
  if (custom) return custom;
  const domain = siteDomain();
  return domain === "trigger.dev" ? "Trigger.dev" : domain;
}

export function docsUrl(): string {
  const raw = process.env.DOCDRIFT_DOCS_URL?.trim();
  const url = raw ? (/^https?:\/\//i.test(raw) ? raw : `https://${raw}`) : `https://${siteDomain()}/docs`;
  const u = new URL(stripSlash(url));
  u.protocol = "https:";
  u.hash = "";
  u.search = "";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "");
  return `${u.protocol}//${u.hostname}${path}`;
}

export function docsHost(): string {
  return new URL(docsUrl()).hostname;
}

export function docsPrefix(): string {
  const path = new URL(docsUrl()).pathname.replace(/\/+$/, "");
  return path === "/" ? "" : path;
}

export function docsSiteFilter(): string {
  return `${docsHost()}${docsPrefix()}`;
}

export function changelogUrl(): string {
  const raw = process.env.DOCDRIFT_CHANGELOG_URL?.trim();
  const url = raw ? (/^https?:\/\//i.test(raw) ? raw : `https://${raw}`) : `https://${siteDomain()}/changelog`;
  const u = new URL(stripSlash(url));
  u.protocol = "https:";
  u.hash = "";
  u.search = "";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "");
  return `${u.protocol}//${u.hostname}${path}`;
}

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
