# Claude Reset Alerts

Texts and emails you when Anthropic gives Claude Pro subscribers something extra: free limit resets, 2x usage, Fable access,
credits, stickers and so on. Each alert says what it is, how to get it and when it ends in Central time. Anything that is lost
if unused gets one reminder on its last day.

Status page: https://claude-reset-alerts.reloru.workers.dev

## How it works

A Cloudflare Worker runs every 15 minutes and reads:

| Source | What it catches |
| --- | --- |
| [Claude Help Center](https://support.claude.com/en/) article list | New promotion articles, usually live when the offer starts |
| Three standing Help Center articles, plus the article behind each live offer | Fable joining Pro, changed limits, extended deadlines |
| [Anthropic news](https://www.anthropic.com/news) | Launch posts that mention extra usage |
| [clauderesets.com](https://clauderesets.com/) feed | Resets Anthropic only posts on X |
| Bing News search | Anything the others miss |

A Workers AI model reads each new item and lists what Pro gets. Repeats of an offer already reported are dropped. Offers and
messages are saved in D1 before anything is sent, so a failed send is retried on the next run.

Email goes through Cloudflare Email Service and always works. iMessage goes through Inkbox, which unlinks a phone after 14 days
without a message. The Worker sends a short check-in text after 10 quiet days to prevent that, and if the link does drop, the
next email says how to restore it. An email also says so when a text fails for any other reason.

If a source can't be read for a day, or the model fails on an official post, you get a message about that too.

## Setup

Merging to `main` runs the checks and deploys with Wrangler (`.github/workflows/deploy.yml`). It needs the Actions secrets
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

Worker secrets, set with `wrangler secret put <name>`:

- `ALERT_EMAIL`: where alerts are emailed
- `ALERT_PHONE`: the iMessage number, as +1XXXXXXXXXX
- `IMESSAGE_RECONNECT`: the line added to emails when the iMessage link is down
- `INKBOX_KEY`: Inkbox API key for the identity in `INKBOX_IDENTITY_ID`

## Development

```sh
npm ci
npm run typecheck
npm test
npm run eval   # scores the live model on real past announcements; needs Cloudflare credentials
```
