import { buildRequest, parseReply, type KnownOffer, type Offer } from "./classify.ts";
import { deliver } from "./deliver.ts";
import * as msg from "./messages.ts";
import { articleEdit, pageBody, SOURCES, WATCHED_ARTICLES, type Source } from "./sources.ts";
import { centralHour } from "./text.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ITEMS_PER_RUN = 12;
const READ_ATTEMPTS = 4;

interface Item { source: string; key: string; title: string; url: string; body: string | null; attempts: number }

export async function run(env: Env, now: number): Promise<void> {
  await Promise.all([
    ...SOURCES.map((s) => tracked(env, s.name, s.label, now, () => collect(env, s, now))),
    tracked(env, "article-edits", "edits to Claude Help Center articles", now, () => checkEdits(env, now)),
  ]);
  await readPending(env, now);
  await remind(env, now);
  await keepIMessageAlive(env, now);
  await deliver(env, now);
}

/** Records success or failure of one part, and reports it once after a full day of failures. */
async function tracked(env: Env, name: string, label: string, now: number, work: () => Promise<D1PreparedStatement[]>): Promise<void> {
  try {
    await env.DB.batch([
      ...(await work()),
      env.DB.prepare(
        `INSERT INTO sources (name, last_ok) VALUES (?1, ?2)
         ON CONFLICT (name) DO UPDATE SET last_ok = ?2, failing_since = NULL, last_error = NULL, failure_alerted = 0`,
      ).bind(name, now),
    ]);
  } catch (e) {
    const error = String(e).slice(0, 300);
    console.error(JSON.stringify({ event: "source_failed", source: name, error }));
    const row = await env.DB.prepare(
      `INSERT INTO sources (name, failing_since, last_error) VALUES (?1, ?2, ?3)
       ON CONFLICT (name) DO UPDATE SET failing_since = coalesce(failing_since, ?2), last_error = ?3
       RETURNING failing_since, failure_alerted`,
    ).bind(name, now, error).first<{ failing_since: number; failure_alerted: number }>();
    if (row && !row.failure_alerted && now - row.failing_since >= DAY) {
      await env.DB.batch([
        env.DB.prepare("UPDATE sources SET failure_alerted = 1 WHERE name = ?").bind(name),
        msg.insertMessage(env.DB, msg.sourceDown(label, row.failing_since, error), now),
      ]);
    }
  }
}

async function collect(env: Env, source: Source, now: number): Promise<D1PreparedStatement[]> {
  const found = await source.list();
  const [seen, state] = await Promise.all([
    env.DB.prepare("SELECT key FROM items WHERE source = ?").bind(source.name).all<{ key: string }>(),
    env.DB.prepare("SELECT last_ok FROM sources WHERE name = ?").bind(source.name).first<{ last_ok: number | null }>(),
  ]);
  const keys = new Set(seen.results.map((r) => r.key));
  const firstRun = !state?.last_ok;
  const rows = found.filter((f) => !keys.has(f.key)).map((f) => ({
    ...f,
    // Undated entries count as news only once there is a baseline to compare with.
    status: (f.published === null ? !firstRun : f.published > now - 7 * DAY) ? "pending" : "baseline",
  }));
  if (!rows.length) return [];
  console.log(JSON.stringify({ event: "new_items", source: source.name, count: rows.length, pending: rows.filter((r) => r.status === "pending").length }));
  return [
    env.DB.prepare(
      `INSERT OR IGNORE INTO items (source, key, title, url, body, status, first_seen)
       SELECT ?1, value ->> 'key', value ->> 'title', value ->> 'url', value ->> 'body', value ->> 'status', ?2 FROM json_each(?3)`,
    ).bind(source.name, now, JSON.stringify(rows)),
  ];
}

/** Compares standing articles, and the article behind each live offer, with the text saved last time. */
async function checkEdits(env: Env, now: number): Promise<D1PreparedStatement[]> {
  const live = await env.DB.prepare(
    "SELECT DISTINCT url, title FROM offers WHERE url LIKE 'https://support.claude.com/%' AND (ends_at > ?1 OR (ends_at IS NULL AND found_at > ?1 - ?2))",
  ).bind(now, 60 * DAY).all<{ url: string; title: string }>();
  const articles = new Map([...live.results, ...WATCHED_ARTICLES].map((a) => [a.url, a.title]));
  const saved = new Map(
    (await env.DB.prepare("SELECT url, body FROM pages").all<{ url: string; body: string }>()).results.map((p) => [p.url, p.body]),
  );
  const out: D1PreparedStatement[] = [];
  for (const [url, title] of articles) {
    const body = await pageBody(url);
    const before = saved.get(url);
    if (before === body) continue;
    out.push(env.DB.prepare("INSERT INTO pages (url, body) VALUES (?1, ?2) ON CONFLICT (url) DO UPDATE SET body = ?2").bind(url, body));
    const edit = before === undefined ? null : articleEdit(title, before, body);
    if (edit) {
      out.push(
        env.DB.prepare("INSERT OR IGNORE INTO items (source, key, title, url, body, status, first_seen) VALUES ('help-center', ?, ?, ?, ?, 'pending', ?)")
          .bind(`edit:${now}:${url}`, title, url, edit, now),
      );
    }
  }
  return out;
}

async function readPending(env: Env, now: number): Promise<void> {
  // Official pages first, so that later repeats in the press match an offer already on file.
  const { results } = await env.DB.prepare(
    "SELECT source, key, title, url, body, attempts FROM items WHERE status = 'pending' ORDER BY source = 'news-search', attempts, first_seen LIMIT ?",
  ).bind(ITEMS_PER_RUN).all<Item>();
  for (const item of results) {
    const source = SOURCES.find((s) => s.name === item.source)!;
    try {
      const body = item.body ?? (await pageBody(item.url));
      const known = await knownOffers(env, now);
      const reply = await env.AI.run(env.MODEL, buildRequest({ title: item.title, body, label: source.label }, known, now));
      const offers = parseReply(reply, known, now);
      await env.DB.batch(record(env, item, source, body, offers, known, now));
      console.log(JSON.stringify({ event: "read", source: item.source, title: item.title, offers: offers.map((o) => [o.kind, o.title, o.sameAs]) }));
    } catch (e) {
      const last = item.attempts + 1 >= READ_ATTEMPTS;
      console.error(JSON.stringify({ event: "read_failed", source: item.source, title: item.title, attempt: item.attempts + 1, error: String(e) }));
      await env.DB.batch([
        env.DB.prepare("UPDATE items SET attempts = attempts + 1, status = ? WHERE source = ? AND key = ?")
          .bind(last ? "failed" : "pending", item.source, item.key),
        ...(last && source.trust !== "press" ? [msg.insertMessage(env.DB, msg.unreadable(source.label, item.title, item.url), now)] : []),
      ]);
    }
  }
}

interface Known extends KnownOffer { kind: string; url: string }

async function knownOffers(env: Env, now: number): Promise<Known[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, kind, title, url, ends_at, found_at FROM offers WHERE found_at > ?1 - ?2 OR ends_at > ?1 ORDER BY id",
  ).bind(now, 60 * DAY).all<Known>();
  return results;
}

/** The announcement itself, when a tracker or news entry links to it. */
export function bestUrl(item: { url: string }, body: string): string {
  return /https:\/\/(?:support\.claude\.com|www\.anthropic\.com|x\.com)\/[\w\-/]+/.exec(`${item.url} ${body}`)?.[0] ?? item.url;
}

function record(env: Env, item: Item, source: Source, body: string, offers: Offer[], known: Known[], now: number): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  const url = bestUrl(item, body);
  const fresh: Offer[] = [];
  for (const o of offers) {
    const same = known.find((k) => k.id === o.sameAs);
    if (!same) {
      // A dozen sites cover each giveaway in their own words, so press needs a firmer match than the reader's opinion.
      const covered = known.some((k) => k.kind === o.kind && k.found_at > now - 14 * DAY);
      if (source.trust !== "press" || (o.proConfirmed && !covered)) fresh.push(o);
      continue;
    }
    if (source.trust === "press" || o.endsAt === null) continue;
    const moved = same.ends_at !== null && Math.abs(o.endsAt - same.ends_at) >= 20 * HOUR;
    // Only an edit of the announcement itself can move a deadline. Other mentions just fill in a missing one.
    if (same.ends_at === null || (moved && item.key.startsWith("edit:"))) {
      out.push(env.DB.prepare("UPDATE offers SET ends_at = ?, reminded_at = NULL WHERE id = ?").bind(o.endsAt, same.id));
      if (moved) out.push(msg.insertMessage(env.DB, msg.deadlineMoved(same.title, o.endsAt, url), now));
    }
  }
  for (const o of fresh) {
    out.push(
      env.DB.prepare(
        "INSERT INTO offers (kind, title, summary, how, claim, pro_confirmed, url, source, ends_at, found_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(o.kind, o.title, o.summary, o.how, o.claim ? 1 : 0, o.proConfirmed ? 1 : 0, url, source.label, o.endsAt, now),
    );
  }
  if (fresh.length) out.push(msg.insertMessage(env.DB, msg.newOffers(fresh, source, url), now));
  out.push(env.DB.prepare("UPDATE items SET status = 'done', attempts = attempts + 1 WHERE source = ? AND key = ?").bind(item.source, item.key));
  return out;
}

/** One nudge on the last day for anything that is lost if unused, at a waking hour in Central time. */
async function remind(env: Env, now: number): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT id, title, how, url, ends_at FROM offers
     WHERE claim = 1 AND reminded_at IS NULL AND ends_at > ?1 AND ends_at <= ?1 + ?2 AND found_at < ?1 - ?3`,
  ).bind(now, DAY, 6 * HOUR).all<{ id: number; title: string; how: string | null; url: string; ends_at: number }>();
  const hour = centralHour(now);
  for (const o of results) {
    if ((hour < 9 || hour >= 22) && o.ends_at - now > 4 * HOUR) continue;
    await env.DB.batch([
      env.DB.prepare("UPDATE offers SET reminded_at = ? WHERE id = ?").bind(now, o.id),
      msg.insertMessage(env.DB, msg.lastDay(o), now),
    ]);
  }
}

/** Inkbox unlinks a phone after 14 silent days, so a quiet stretch gets a short check-in text. */
async function keepIMessageAlive(env: Env, now: number): Promise<void> {
  const last = await env.DB.prepare("SELECT max(created_at) AS at FROM messages").first<{ at: number | null }>();
  if (!last?.at || now - last.at < 10 * DAY) return;
  const live = await env.DB.prepare("SELECT title, ends_at FROM offers WHERE ends_at > ? ORDER BY ends_at").bind(now).all<{ title: string; ends_at: number }>();
  await msg.insertMessage(env.DB, msg.checkIn(live.results), now).run();
}
