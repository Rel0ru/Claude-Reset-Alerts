// Runs the real model on real past announcements. Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
import { readFileSync } from "node:fs";
import { buildRequest, parseReply, type KnownOffer, type Offer } from "../src/classify.ts";
import { pacificToMs } from "../src/text.ts";

interface Case {
  name: string; today: string; label: string; title: string; body: string; known?: KnownOffer[];
  /** One "kind" or "kind@deadline" per expected offer; "=id" marks a repeat of an offer already on file, which sends nothing and so may also be left out. */
  expect: string[];
}
const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const model = process.env.MODEL ?? /"MODEL": "([^"]+)"/.exec(config)![1]!;
const cases = JSON.parse(readFileSync(new URL("./eval-cases.json", import.meta.url), "utf8")) as Case[];
const runs = Number(process.env.RUNS ?? 1);

interface Result { ok: boolean; missing: string[]; offers: Offer[]; usage: any }

function matches(want: string, got: Offer): boolean {
  const [, kind, deadline, same] = /^([a-z_]+)(?:@([\d\-T:]+))?(?:=(\d+))?$/.exec(want)!;
  return kind === got.kind
    && (!deadline || (got.endsAt !== null && Math.abs(got.endsAt - pacificToMs(deadline)!) < 60_000))
    && got.sameAs === (same ? Number(same) : null);
}

async function run(c: Case, retries = 4): Promise<Result> {
  const now = Date.parse(`${c.today}T20:00:00Z`);
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${model}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(buildRequest(c, c.known ?? [], now)),
      signal: AbortSignal.timeout(50_000),
    },
  );
  if (res.status === 429 && retries) {
    await new Promise((r) => setTimeout(r, 12_000));
    return run(c, retries - 1);
  }
  const json = (await res.json()) as { result: any; errors: unknown };
  if (!res.ok) throw new Error(`HTTP ${res.status} ${JSON.stringify(json.errors)}`);
  const offers = parseReply(json.result, c.known ?? [], now);
  const left = [...offers];
  const missing = c.expect.filter((w) => {
    const i = left.findIndex((o) => matches(w, o));
    if (i >= 0) left.splice(i, 1);
    return i < 0 && !w.includes("=");
  });
  return { ok: !missing.length && !left.length, missing, offers, usage: json.result.usage };
}

let failed = 0, tokensIn = 0, tokensOut = 0;
const jobs = cases.flatMap((c) => Array.from({ length: runs }, () => c));
const queue = [...jobs];
await Promise.all(Array.from({ length: 12 }, async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    try {
      const r = await run(c);
      tokensIn += r.usage?.prompt_tokens ?? 0;
      tokensOut += r.usage?.completion_tokens ?? 0;
      if (!r.ok) failed++;
      console.log(`${r.ok ? "ok  " : "FAIL"} ${c.name}`);
      if (!r.ok || process.env.VERBOSE) {
        if (r.missing.length) console.log("     missing:", r.missing.join(", "));
        for (const o of r.offers) console.log("     got:", JSON.stringify({ ...o, endsAt: o.endsAt && new Date(o.endsAt).toISOString() }));
      }
    } catch (e) {
      failed++;
      console.log(`FAIL ${c.name}: ${e}`);
    }
  }
}));
console.log(`\n${model}: ${jobs.length - failed}/${jobs.length} passed, ${tokensIn} tokens in, ${tokensOut} out`);
process.exitCode = failed ? 1 : 0;
