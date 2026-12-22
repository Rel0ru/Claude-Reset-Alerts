import { SOURCES } from "./sources.ts";
import { centralTime, escapeHtml as e } from "./text.ts";

interface OfferRow { title: string; summary: string; how: string | null; claim: number; url: string; source: string; ends_at: number | null; found_at: number }
interface SourceRow { name: string; last_ok: number | null; failing_since: number | null; last_error: string | null }

const DAY = 86_400_000;

export async function status(db: D1Database, now: number) {
  const [offers, sources] = await Promise.all([
    db.prepare("SELECT * FROM offers ORDER BY found_at DESC, id LIMIT 40").all<OfferRow>(),
    db.prepare("SELECT name, last_ok, failing_since, last_error FROM sources ORDER BY name").all<SourceRow>(),
  ]);
  // Something without an end date, such as a reset already applied, is news for a week.
  const isLive = (o: OfferRow) => (o.ends_at === null ? o.found_at > now - 7 * DAY : o.ends_at > now);
  const live = offers.results.filter(isLive).sort((a, b) => (a.ends_at ?? Infinity) - (b.ends_at ?? Infinity));
  const lastCheck = Math.max(0, ...sources.results.map((s) => s.last_ok ?? 0));
  return {
    // Two missed runs in a row means the schedule itself stopped.
    ok: now - lastCheck < 35 * 60_000 && sources.results.every((s) => s.failing_since === null),
    lastCheck,
    live,
    past: offers.results.filter((o) => !isLive(o)),
    sources: sources.results,
  };
}

function timeLeft(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return "under an hour left";
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} left`;
  return `${Math.floor(hours / 24)} days left`;
}

const LABELS = new Map([...SOURCES.map((s) => [s.name, s.label] as const), ["article-edits", "Help Center article edits"]]);

export function render(s: Awaited<ReturnType<typeof status>>, now: number): string {
  const live = s.live.map((o) => `<li>
<h3>${e(o.title)}</h3>
${o.ends_at ? `<p class="end">${o.claim ? "Use by" : "Until"} ${e(centralTime(o.ends_at))} <span>${timeLeft(o.ends_at - now)}</span></p>` : ""}
<p>${e(o.summary)}</p>
${o.how ? `<p><b>How:</b> ${e(o.how)}</p>` : ""}
<a href="${e(o.url)}">Announcement</a></li>`);
  const past = s.past.map((o) => `<li><a href="${e(o.url)}">${e(o.title)}</a> <span>${o.ends_at ? `ended ${e(centralTime(o.ends_at))}` : e(centralTime(o.found_at))}</span></li>`);
  const sources = s.sources.map((x) => `<li>${e(LABELS.get(x.name) ?? x.name)} <span class="${x.failing_since ? "bad" : ""}">${
    x.failing_since ? `failing since ${e(centralTime(x.failing_since))}: ${e(x.last_error ?? "")}` : "working"}</span></li>`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Claude Pro extras</title>
<style>
:root{color-scheme:light dark;--bg:light-dark(#faf9f5,#1c1b19);--card:light-dark(#fff,#282725);--fg:light-dark(#1f1e1c,#f0eee6);--dim:light-dark(#65625b,#aaa69b);--line:light-dark(#dedbd0,#3d3b37);--accent:light-dark(#a8472a,#e8906f)}
*{box-sizing:border-box}
body{margin:0 auto;max-width:42rem;padding:24px 16px 48px;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
h1{font-size:1.5rem;margin:0}h2{font-size:1rem;margin:32px 0 8px}h3{font-size:1.15rem;margin:0}
p{margin:6px 0}ul{list-style:none;margin:0;padding:0}a{color:var(--accent)}
span,.dim{color:var(--dim)}.bad{color:var(--accent)}
.live li{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:12px}
.live a{display:inline-block;padding:8px 0 0}.end{font-weight:600}.end span{font-weight:400;display:inline-block}
.rows li{padding:8px 0;border-bottom:1px solid var(--line)}.rows span{display:block;font-size:.9rem}
</style></head><body>
<h1>Claude Pro extras</h1>
<p class="dim">${s.lastCheck ? `Last checked ${e(centralTime(s.lastCheck))}` : "First check hasn't run yet"}</p>
<h2>Live now</h2>
${live.length ? `<ul class="live">${live.join("")}</ul>` : `<p class="dim">Nothing extra for Pro right now.</p>`}
${past.length ? `<h2>Past</h2><ul class="rows">${past.join("")}</ul>` : ""}
<h2>Sources</h2><ul class="rows">${sources.join("")}</ul>
</body></html>`;
}
