const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] !== "#") return NAMED[e.toLowerCase()] ?? whole;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Visible text, one block element per line. */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/ul|\/ol|\/table)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** The article element when there is one, else the main element, else the whole page. */
export function mainText(html: string): string {
  const main = /<article\b[\s\S]*<\/article>/i.exec(html) ?? /<main\b[\s\S]*<\/main>/i.exec(html);
  return htmlToText(main?.[0] ?? html);
}

const HEAD = 2_000;
const LONG = 12_000;
const PLAN_TALK = /\bresets?\b|\busage\b|\bcredits?\b|\bfree\b|\bPro\b|\bplans?\b|subscri|promo|holiday|\bgifts?\b|bonus/i;

/** Launch posts run past 40,000 characters and bury the giveaway near the end, so keep the opening plus every line about plans. */
export function condense(text: string): string {
  if (text.length <= LONG) return text;
  const rest = text.slice(HEAD).split("\n").filter((l) => PLAN_TALK.test(l));
  return `${text.slice(0, HEAD)}\n[...]\n${rest.join("\n")}`.slice(0, LONG);
}

export function addedLines(before: string, after: string): string {
  const old = new Set(before.split("\n"));
  return after.split("\n").filter((l) => !old.has(l)).join("\n");
}

const PACIFIC = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

function pacificWallClock(ms: number): number {
  const p = Object.fromEntries(PACIFIC.formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
}

/** Anthropic states deadlines in Pacific time. "2026-12-24" means the end of that day. */
export function pacificToMs(s: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(s.trim());
  if (!m) return null;
  const wall = Date.parse(`${m[1]}T${m[2] ?? "23:59"}:00Z`);
  if (Number.isNaN(wall)) return null;
  // Two passes settle the offset when the first guess lands on the other side of a clock change.
  let utc = wall;
  for (let i = 0; i < 2; i++) utc += wall - pacificWallClock(utc);
  return utc;
}

const CENTRAL = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

export const centralTime = (ms: number): string => `${CENTRAL.format(ms)} CT`;

export function centralHour(ms: number): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hourCycle: "h23", hour: "2-digit" }).format(ms));
}
