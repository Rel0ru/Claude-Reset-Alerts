import type { Offer } from "./classify.ts";
import type { Source } from "./sources.ts";
import { centralTime } from "./text.ts";

export interface Message { subject: string; body: string; imessageOnly?: boolean }

export function insertMessage(db: D1Database, m: Message, now: number): D1PreparedStatement {
  return db
    .prepare("INSERT INTO messages (id, subject, body, created_at, imessage_only) VALUES (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), m.subject, m.body, now, m.imessageOnly ? 1 : 0);
}

const lines = (...parts: (string | null | false)[]): string => parts.filter(Boolean).join("\n");

export function newOffers(offers: Offer[], source: Pick<Source, "label" | "trust">, url: string): Message {
  const blocks = offers.map((o) =>
    lines(
      offers.length > 1 && o.title.toUpperCase(),
      o.summary,
      o.how && `How: ${o.how}`,
      o.endsAt !== null && `${o.claim ? "Use it by" : "Runs until"} ${centralTime(o.endsAt)}`,
      !o.proConfirmed && "The announcement doesn't say whether Pro is included.",
    ),
  );
  return {
    subject: `🎁 Claude Pro: ${offers.map((o) => o.title).join(" + ")}`,
    body: [...blocks, lines(source.trust === "press" && "Reported in the news. Not seen on Anthropic's own pages yet.", url)].join("\n\n"),
  };
}

export function deadlineMoved(title: string, endsAt: number, url: string): Message {
  return { subject: `🎁 Claude Pro: new end date for ${title}`, body: `Now ends ${centralTime(endsAt)}.\n\n${url}` };
}

export function lastDay(o: { title: string; how: string | null; ends_at: number; url: string }): Message {
  return {
    subject: `⏰ Last day: ${o.title}`,
    body: lines(`Gone after ${centralTime(o.ends_at)}. Ignore this if you've already used it.`, o.how && `How: ${o.how}`, `\n${o.url}`),
  };
}

export function unreadable(label: string, title: string, url: string): Message {
  return {
    subject: `Claude: new post I couldn't read`,
    body: `${label} posted "${title}", and the automatic reader failed on it. It may or may not be a giveaway.\n\n${url}`,
  };
}

export function sourceDown(label: string, since: number, error: string): Message {
  return { subject: `⚠️ Claude alerts: can't read ${label}`, body: `Failing since ${centralTime(since)}: ${error}\nThe other sources are still being checked.` };
}

export function checkIn(live: { title: string; ends_at: number | null }[]): Message {
  const list = live.map((o) => `• ${o.title}${o.ends_at ? ` (until ${centralTime(o.ends_at)})` : ""}`);
  return {
    subject: "Claude alerts check-in",
    body: `Still watching. ${list.length ? `Live for Pro now:\n${list.join("\n")}` : "Nothing extra for Pro right now."}`,
    imessageOnly: true,
  };
}
