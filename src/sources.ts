import { addedLines, condense, decodeEntities, htmlToText, mainText } from "./text.ts";

const UA = "Mozilla/5.0 (compatible; claude-reset-alerts/1.0)";

export interface Found {
  key: string;
  title: string;
  url: string;
  /** Text to classify. Null means: fetch the page when it is this item's turn. */
  body: string | null;
  published: number | null;
}

export interface Source {
  name: string;
  label: string;
  /** Press can be wrong or speculative. Its alerts say so, and it never edits an offer already on file. */
  trust: "official" | "tracker" | "press";
  list(): Promise<Found[]>;
}

export async function get(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  return res.text();
}

export const pageBody = async (url: string): Promise<string> => condense(mainText(await get(url)));

export interface FeedItem { title: string; link: string; guid: string; description: string; published: number | null }

export function parseRss(xml: string): FeedItem[] {
  if (!/<rss\b/i.test(xml)) throw new Error("not an RSS feed");
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item = ""]) => {
    const tag = (name: string) => {
      const raw = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(item)?.[1] ?? "";
      return decodeEntities(raw.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1")).trim();
    };
    const published = Date.parse(tag("pubDate"));
    return {
      title: tag("title"),
      link: tag("link"),
      guid: tag("guid") || tag("link"),
      description: htmlToText(tag("description")),
      published: Number.isNaN(published) ? null : published,
    };
  });
}

/** Every help-center page embeds the full article tree, which lists a new article hours before the sitemap does. */
export function parseHelpCenter(html: string): Found[] {
  const found = new Map<string, Found>();
  const re = /"title":"((?:[^"\\]|\\.)*)","url":"(https:\/\/support\.claude\.com\/en\/articles\/(\d+)[^"]*)"/g;
  for (const [, title = "", url = "", id = ""] of html.matchAll(re)) {
    found.set(id, { key: id, title: JSON.parse(`"${title}"`) as string, url, body: null, published: null });
  }
  // A redesign that breaks the pattern has to show up as a failure, not as "no news".
  if (found.size < 50) throw new Error(`help center layout changed: ${found.size} articles found`);
  return [...found.values()];
}

/** Major launches sit at the site root instead of under /news/, so every internal link counts and the first run is the baseline. */
export function parseNewsPage(html: string): Found[] {
  const paths = new Set([...html.matchAll(/href="(\/(?:news\/)?[a-z0-9][a-z0-9-]*)"/g)].map((m) => m[1]!));
  if (paths.size < 20) throw new Error(`news page layout changed: ${paths.size} links found`);
  return [...paths].map((path) => ({
    key: path, title: path.split("/").at(-1)!.replaceAll("-", " "), url: `https://www.anthropic.com${path}`, body: null, published: null,
  }));
}

/** Bing wraps each link in a redirect whose url parameter is the article. */
export function unwrapBing(link: string): string {
  try {
    return new URL(link).searchParams.get("url") ?? link;
  } catch {
    return link;
  }
}

const NEWS_QUERIES = ["Claude limit reset Anthropic", "Claude Pro free usage promotion Anthropic", "Claude Fable Pro plan included"];
const NEWS_MAX_AGE = 3 * 86_400_000;

export const SOURCES: Source[] = [
  {
    name: "help-center",
    label: "Claude Help Center",
    trust: "official",
    list: async () => parseHelpCenter(await get("https://support.claude.com/en/")),
  },
  {
    name: "anthropic-news",
    label: "Anthropic news",
    trust: "official",
    list: async () => parseNewsPage(await get("https://www.anthropic.com/news")),
  },
  {
    // Hand-kept log of resets, including the ones Anthropic only posts on X.
    name: "clauderesets",
    label: "clauderesets.com",
    trust: "tracker",
    list: async () =>
      parseRss(await get("https://clauderesets.com/feed.xml")).map((i) => ({
        key: i.guid, title: i.title, url: i.link, body: i.description, published: i.published,
      })),
  },
  {
    name: "news-search",
    label: "news coverage",
    trust: "press",
    list: async () => {
      const feeds = await Promise.all(
        NEWS_QUERIES.map((q) => get(`https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss`)),
      );
      const cutoff = Date.now() - NEWS_MAX_AGE;
      const found = new Map<string, Found>();
      for (const i of feeds.flatMap(parseRss)) {
        if (i.published === null || i.published < cutoff) continue;
        const url = unwrapBing(i.link);
        found.set(url, { key: url, title: i.title, url, body: i.description, published: i.published });
      }
      return [...found.values()];
    },
  },
];

/** Standing articles that get edited in place when Pro gains or loses something. */
export const WATCHED_ARTICLES = [
  { url: "https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan", title: "Claude Fable models on your plan" },
  { url: "https://support.claude.com/en/articles/17007452-what-is-a-limit-reset", title: "What is a limit reset?" },
  { url: "https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work", title: "How do usage and length limits work?" },
];

export function articleEdit(title: string, before: string, after: string): string | null {
  const added = addedLines(before, after);
  return added ? `The article "${title}" was edited. Text added or reworded:\n${added}` : null;
}
