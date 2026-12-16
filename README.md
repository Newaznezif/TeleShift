# TeleShift

TeleShift relays new text posts from a public Telegram channel preview to a destination channel using a Telegram bot.

## Current MVP scope

- Reads the public preview at `https://t.me/s/<channel>`.
- Forwards newly detected text posts in chronological order.
- Stores the last processed post ID in Upstash Redis to prevent duplicate forwarding.
- Uses the Telegram Bot API to publish to the destination channel.
- Protects the sync endpoint with a bearer secret for scheduled requests.
- The first sync initializes the cursor and does not copy historical posts.

**Known limitation:** this initial version forwards text-only posts. Photo, video, document, and album forwarding are not implemented yet. Public Telegram preview markup is not a guaranteed API and may change or restrict automated requests.

## Environment variables

Set these in Vercel Project Settings → Environment Variables:

| Variable | Description |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Token for the existing bot. Keep secret. |
| `TELEGRAM_TARGET_CHAT_ID` | Destination channel, e.g. `@ETHIO_STUDENTS_PAGE` |
| `SOURCE_CHANNEL_USERNAME` | Public source username without `@`, e.g. `opportunity_alerts` |
| `UPSTASH_REDIS_REST_URL` | Upstash Redis REST URL |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST token |
| `CRON_SECRET` | Long random secret used to authorize scheduled sync calls |

## Run locally

```bash
npm install
npm run dev
```

Call the sync endpoint with:

```bash
curl -H "Authorization: Bearer YOUR_CRON_SECRET" http://localhost:3000/api/sync
```

## Scheduling

Use an external scheduler such as cron-job.org to call `https://YOUR_DOMAIN/api/sync` once per minute with header `Authorization: Bearer YOUR_CRON_SECRET`. Do not expose the secret in a public URL.

## Deployment

Import this repository into Vercel, add the environment variables, and deploy. Configure the scheduler only after testing the endpoint manually.
