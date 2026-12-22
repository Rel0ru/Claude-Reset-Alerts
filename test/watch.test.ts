import { applyD1Migrations, reset } from "cloudflare:test";
import { env as testEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, status } from "../src/page.ts";
import { run } from "../src/watch.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const START = Date.parse("2026-12-22T16:00:00Z"); // 10 AM Central
const HOLIDAY = "https://support.claude.com/en/articles/19096155";

let web: Record<string, () => string>;
let articles: Record<string, { title: string; body: string }>;
let feed: { id: string; title: string; body: string; published: number }[];
let press: { url: string; title: string; published: number }[];
let answers: Record<string, object[] | Error>;
let emails: { subject: string; text: string }[];
let texts: string[];
let inkbox: () => Response;
let emailFails: boolean;
let clock: number;

const offer = (over: object = {}) => ({
  evidence: "", pro: "yes", kind: "reset", title: "Free limit reset", summary: "Clears five-hour and weekly usage.",
  how: "Settings > Usage", claim: true, ends: "2026-12-24T23:59", same_as: null, ...over,
});
const rss = (items: { link: string; title: string; body: string; published: number }[]) =>
  `<rss><channel>${items.map((i) => `<item><title>${i.title}</title><link>${i.link}</link><description>${i.body}</description><pubDate>${new Date(i.published).toUTCString()}</pubDate></item>`).join("")}</channel></rss>`;

const env = {
  ...testEnv,
  AI: {
    run: async (_model: string, req: { messages: { content: string }[] }) => {
      const title = /^Title: (.*)$/m.exec(req.messages[1]!.content)![1]!;
      const answer = answers[title] ?? [];
      if (answer instanceof Error) throw answer;
      return { choices: [{ message: { content: JSON.stringify({ offers: answer }) } }] };
    },
  },
  EMAIL: {
    send: async (m: { subject: string; text: string }) => {
      if (emailFails) throw new Error("E_INTERNAL_SERVER_ERROR");
      emails.push(m);
      return { messageId: "1" };
    },
  },
} as unknown as Env;

/** Advances the clock, then runs the schedule once. */
async function tick(ms = 15 * 60_000) {
  clock += ms;
  vi.setSystemTime(clock);
  await run(env, clock);
}

beforeEach(async () => {
  await applyD1Migrations(testEnv.DB, (testEnv as unknown as { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }).TEST_MIGRATIONS);
  clock = START - 15 * 60_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  articles = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [String(1000 + i), { title: `Article ${i}`, body: "Help text" }]));
  feed = [];
  press = [];
  answers = {};
  emails = [];
  texts = [];
  emailFails = false;
  inkbox = () => Response.json({ id: "x" });
  web = {
    "https://support.claude.com/en/": () =>
      Object.entries(articles).map(([id, a]) => JSON.stringify({ title: a.title, url: `https://support.claude.com/en/articles/${id}-x` })).join(","),
    "https://www.anthropic.com/news": () => Array.from({ length: 25 }, (_, i) => `<a href="/news/post-${i}">`).join(""),
    "https://clauderesets.com/feed.xml": () => rss(feed.map((f) => ({ ...f, link: `https://clauderesets.com/resets/${f.id}` }))),
  };
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://inkbox.ai/")) {
      const res = inkbox();
      if (res.ok) texts.push((JSON.parse(init!.body as string) as { text: string }).text);
      return res;
    }
    if (url.startsWith("https://www.bing.com/")) return new Response(rss(press.map((p) => ({ ...p, link: p.url, body: p.title }))));
    const id = /articles\/(\d+)/.exec(url)?.[1];
    if (id) return new Response(`<article><p>${(articles[id]?.body ?? "Standing article").replaceAll("\n", "</p><p>")}</p></article>`);
    const page = web[url];
    return page ? new Response(page()) : new Response("", { status: 404 });
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await reset();
});

const holidayFeed = () => ({ id: "holiday", title: "Holiday offer", body: `One reset plus 2x. Source: ${HOLIDAY}`, published: START - DAY });

describe("finding offers", () => {
  it("stays quiet about old news on the first run but reports what is live", async () => {
    feed = [holidayFeed(), { id: "old", title: "November reset", body: "", published: START - 40 * DAY }];
    answers = {
      "Holiday offer": [offer(), offer({ kind: "extra_usage", title: "2x usage", claim: false, how: null, ends: "2027-01-03T16:00" })],
      "November reset": [offer({ title: "SHOULD NOT APPEAR" })],
      "Article 3": [offer({ title: "SHOULD NOT APPEAR" })],
    };
    await tick();
    expect(emails).toHaveLength(1);
    expect(emails[0]!.subject).toBe("🎁 Claude Pro: Free limit reset + 2x usage");
    expect(emails[0]!.text).toContain("Use it by Fri, Dec 25, 1:59 AM CT");
    expect(emails[0]!.text).toContain("Runs until Sun, Jan 3, 6:00 PM CT");
    expect(emails[0]!.text).toContain(HOLIDAY);
    expect(texts).toHaveLength(1);
    await tick();
    expect(emails).toHaveLength(1);
  });

  it("reports a new help-center article once", async () => {
    await tick();
    articles["2000"] = { title: "Fable on Pro week", body: "Pro includes Fable this week." };
    answers["Fable on Pro week"] = [offer({ kind: "model_access", title: "Fable included for a week", claim: false, ends: "2026-12-30" })];
    await tick();
    await tick();
    expect(emails.map((e) => e.subject)).toEqual(["🎁 Claude Pro: Fable included for a week"]);
  });

  it("does not repeat an offer when the press covers it, even if the reader calls it new", async () => {
    feed = [holidayFeed()];
    answers["Holiday offer"] = [offer()];
    await tick();
    press = [{ url: "https://example.com/a", title: "Anthropic plays Santa", published: START }, { url: "https://example.com/b", title: "Rumor", published: START }];
    answers["Anthropic plays Santa"] = [offer({ title: "One-time reset" })];
    answers["Rumor"] = [offer({ kind: "credit", title: "Maybe credits", pro: "unclear" })];
    await tick();
    expect(emails).toHaveLength(1);
  });

  it("reports a press-only offer and says Anthropic's pages don't show it", async () => {
    await tick();
    press = [{ url: "https://example.com/a", title: "Free credits", published: START }];
    answers["Free credits"] = [offer({ kind: "credit", title: "$20 in credits" })];
    await tick();
    expect(emails[0]!.text).toContain("Not seen on Anthropic's own pages yet");
  });

  it("reports an extended deadline when the announcement is edited", async () => {
    articles["19096155"] = { title: "Holiday", body: "2x until January 3." };
    feed = [holidayFeed()];
    answers["Holiday offer"] = [offer({ kind: "extra_usage", title: "2x usage", claim: false, ends: "2027-01-03T16:00" })];
    await tick(); // finds the offer
    await tick(); // saves its article
    articles["19096155"].body = "2x until January 10.";
    answers["2x usage"] = [offer({ kind: "extra_usage", title: "2x usage", claim: false, ends: "2027-01-10T16:00", same_as: 1 })];
    await tick();
    await tick();
    expect(emails.map((e) => e.subject)).toEqual(["🎁 Claude Pro: 2x usage", "🎁 Claude Pro: new end date for 2x usage"]);
    expect(emails[1]!.text).toContain("Jan 10");
  });
});

describe("reminders", () => {
  it("nudges once on the last day, during waking hours", async () => {
    feed = [holidayFeed()];
    answers["Holiday offer"] = [offer()];
    await tick();
    await tick(Date.parse("2026-12-24T08:15:00Z") - clock); // 2:15 AM Central, under 24 hours left
    expect(emails).toHaveLength(1);
    await tick(Date.parse("2026-12-24T15:00:00Z") - clock); // 9 AM Central
    await tick();
    expect(emails.map((e) => e.subject)).toEqual(["🎁 Claude Pro: Free limit reset", "⏰ Last day: Free limit reset"]);
  });

  it("sends an iMessage check-in after ten quiet days, with no email", async () => {
    feed = [holidayFeed()];
    answers["Holiday offer"] = [offer()];
    await tick();
    await tick(11 * DAY);
    await tick();
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain("Still watching");
    expect(emails).toHaveLength(1);
  });
});

describe("when something breaks", () => {
  beforeEach(() => {
    feed = [holidayFeed()];
    answers["Holiday offer"] = [offer()];
  });

  it("emails reconnect steps when the iMessage link has expired, and stops retrying it", async () => {
    let calls = 0;
    inkbox = () => (calls++, Response.json({ detail: { error: "imessage_connection_expired" } }, { status: 409 }));
    await tick();
    await tick();
    expect(emails).toHaveLength(1);
    expect(emails[0]!.text).toContain("Text connect to turn texts back on.");
    expect(calls).toBe(1);
  });

  it("says in the email that the text failed, then texts once the key works again", async () => {
    inkbox = () => Response.json({ detail: "Unauthorized" }, { status: 401 });
    await tick();
    expect(emails[0]!.text).toContain("The text version failed. Error: Inkbox HTTP 401");
    inkbox = () => Response.json({ id: "x" });
    await tick();
    expect(texts).toHaveLength(1);
    expect(emails).toHaveLength(1);
  });

  it("retries a failed email without texting twice", async () => {
    emailFails = true;
    await tick();
    emailFails = false;
    await tick();
    expect(emails).toHaveLength(1);
    expect(texts).toHaveLength(1);
  });

  it("sends the raw link when the reader keeps failing", async () => {
    answers["Holiday offer"] = new Error("model deprecated");
    for (let i = 0; i < 6; i++) await tick();
    expect(emails.map((e) => e.subject)).toEqual(["Claude: new post I couldn't read"]);
    expect(emails[0]!.text).toContain("Holiday offer");
  });

  it("keeps working when one source is down and says so once after a day", async () => {
    web["https://www.anthropic.com/news"] = () => "<html>redesign</html>";
    await tick();
    expect(emails).toHaveLength(1);
    expect((await status(env.DB, clock)).ok).toBe(false);
    await tick(DAY);
    await tick();
    expect(emails.map((e) => e.subject)).toContain("⚠️ Claude alerts: can't read Anthropic news");
    expect(emails.filter((e) => e.subject.startsWith("⚠️"))).toHaveLength(1);
  });
});

describe("status page", () => {
  it("shows live offers with time left and escapes their text", async () => {
    feed = [holidayFeed()];
    answers["Holiday offer"] = [offer({ title: "<img src=x>" })];
    await tick();
    const s = await status(env.DB, clock);
    const html = render(s, clock);
    expect(s.ok).toBe(true);
    expect(html).not.toContain("<img");
    expect(html).toContain("2 days left");
    expect((await status(env.DB, clock + 4 * DAY)).live).toHaveLength(0);
  });
});
