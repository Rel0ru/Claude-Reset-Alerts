import { describe, expect, it } from "vitest";
import { parseReply } from "../src/classify.ts";
import { parseHelpCenter, parseNewsPage, parseRss, unwrapBing } from "../src/sources.ts";
import { condense, mainText, pacificToMs } from "../src/text.ts";
import { bestUrl } from "../src/watch.ts";

const iso = (s: string) => new Date(pacificToMs(s)!).toISOString();

describe("Pacific deadlines", () => {
  it("handles winter, summer, date-only and clock-change days", () => {
    expect(iso("2026-12-24T23:59")).toBe("2026-12-25T07:59:00.000Z");
    expect(iso("2026-07-19T23:59")).toBe("2026-07-20T06:59:00.000Z");
    expect(iso("2026-12-24")).toBe("2026-12-25T07:59:00.000Z");
    expect(iso("2027-03-14T12:00")).toBe("2027-03-14T19:00:00.000Z");
    expect(iso("2026-11-01T00:30")).toBe("2026-11-01T07:30:00.000Z");
    expect(pacificToMs("soon")).toBeNull();
  });
});

describe("page text", () => {
  it("keeps the giveaway line of a long launch post", () => {
    const filler = Array.from({ length: 900 }, (_, i) => `Benchmark paragraph number ${i} about coding.`).join("\n");
    const out = condense(`Launch\n${filler}\nPro subscribers get one free reset.\n${filler}`);
    expect(out).toContain("Pro subscribers get one free reset.");
    expect(out.length).toBeLessThanOrEqual(12_000);
  });

  it("reads only the article and decodes entities", () => {
    const html = "<nav>Menu</nav><article><h1>It&#x27;s on</h1><script>x()</script><p>2x &amp; free</p></article><footer>Terms</footer>";
    expect(mainText(html)).toBe("It's on\n2x & free");
  });
});

describe("source parsers", () => {
  it("fails loudly when a page no longer has the expected links", () => {
    expect(() => parseHelpCenter("<html>redesign</html>")).toThrow(/layout changed/);
    expect(() => parseNewsPage("<html>redesign</html>")).toThrow(/layout changed/);
    expect(() => parseRss("<html>blocked</html>")).toThrow(/not an RSS feed/);
  });

  it("finds launch posts outside /news/", () => {
    const links = Array.from({ length: 25 }, (_, i) => `<a href="/news/post-${i}">`).join("");
    expect(parseNewsPage(`${links}<a href="/claude-opus-5-6-and-sonnet-5-6">`).map((f) => f.url))
      .toContain("https://www.anthropic.com/claude-opus-5-6-and-sonnet-5-6");
  });

  it("reads feeds and unwraps Bing links", () => {
    const [item] = parseRss(
      `<rss><channel><item><title>A &amp; B</title><link>http://www.bing.com/news/apiclick.aspx?ref=x&amp;url=https%3a%2f%2fexample.com%2fa</link><description><![CDATA[<b>Hi</b>]]></description><pubDate>Mon, 21 Dec 2026 15:38:00 GMT</pubDate></item></channel></rss>`,
    );
    expect(item).toMatchObject({ title: "A & B", description: "Hi", published: Date.parse("2026-12-21T15:38:00Z") });
    expect(unwrapBing(item!.link)).toBe("https://example.com/a");
  });

  it("links to the announcement a tracker cites", () => {
    expect(bestUrl({ url: "https://clauderesets.com/r/1" }, "Source: @ClaudeDevs https://x.com/ClaudeDevs/status/123 ")).toBe("https://x.com/ClaudeDevs/status/123");
    expect(bestUrl({ url: "https://example.com/a" }, "nothing")).toBe("https://example.com/a");
  });
});

describe("model replies", () => {
  const now = Date.parse("2026-12-22T00:00:00Z");
  const offer = { pro: "yes", kind: "reset", title: "Free reset", summary: "s", how: null, claim: false, ends: "2026-12-24", same_as: null };
  const reply = (...offers: object[]) => ({ choices: [{ message: { content: JSON.stringify({ offers }) } }] });

  it("drops offers for other plans and offers that are over", () => {
    expect(parseReply(reply({ ...offer, pro: "no" }, { ...offer, ends: "2026-12-10T14:00" }), [], now)).toEqual([]);
  });
  it("treats a reset with a deadline as something to claim", () => {
    expect(parseReply(reply(offer), [], now)[0]).toMatchObject({ claim: true, how: "Settings > Usage > Reset for free" });
  });
  it("ignores a repeat id that isn't on file", () => {
    expect(parseReply(reply({ ...offer, same_as: 99 }), [], now)[0]!.sameAs).toBeNull();
  });
  it("throws on an empty or malformed reply, so the item is retried", () => {
    expect(() => parseReply({ choices: [{ message: { content: null } }] }, [], now)).toThrow();
    expect(() => parseReply({ choices: [{ message: { content: "{}" } }] }, [], now)).toThrow();
  });
});
