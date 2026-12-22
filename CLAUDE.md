# Claude Reset Alerts

Cloudflare Worker (cron, D1, Workers AI, Email Service, Inkbox iMessage). README.md explains what it does.

## Checks
- `npm run typecheck` generates `worker-configuration.d.ts` (gitignored) and runs tsc.
- `npm test` runs in workerd through `@cloudflare/vitest-plugin`, with `fetch`, AI and email faked.
- `npm run eval` calls the real model on `scripts/eval-cases.json`. Run it after changing the prompt, the schema, `condense`
  or `MODEL`. `RUNS=3` repeats each case. `MODEL=<id>` tries another model. It is not in CI because it needs Cloudflare
  credentials and spends Workers AI neurons (about 90 per case).

## Deploy
Push to `main` runs `.github/workflows/deploy.yml`: checks, then D1 migrations, then `wrangler deploy`.
`/health` returns 503 when a source is failing or the cron has missed two runs.

## Layout
- `src/sources.ts`: what is read and how it is parsed. A parser throws when a page's layout changes, so a redesign shows up as
  a failing source and not as silence.
- `src/classify.ts`: prompt, JSON schema and reply parsing.
- `src/watch.ts`: one run, from collecting items to reminders. State changes and the message about them go in one D1 batch.
- `src/deliver.ts`: sends the `messages` outbox.
- `src/page.ts`: status page.

## Facts that shaped the design
- Any Help Center page embeds the full article tree. The Holiday 2026 article was in it while the sitemap still lacked it.
- Launch posts can sit at `anthropic.com/<slug>`, outside `/news/`.
- Logged-out X timelines are stale or empty, Reddit blocks Workers, and Google News disallows its RSS in robots.txt.
- Workers AI retires models. When reading fails four times on an official or tracker item, the raw title and link are sent.
- The repo is public: the recipient's address, number and Inkbox handle are Worker secrets.
