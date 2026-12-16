# TeleShift

TeleShift relays new posts from the public Telegram channel preview `@opportunity_alerts` to the destination channel `@ETHIO_STUDENTS_PAGE` using the Telegram Bot API.

## Current MVP scope

- Reads the public preview at `https://t.me/s/<channel>`.
- Detects new posts and processes them in chronological order.
- Forwards text posts and photo posts (including photo albums) with source links.
- Stores the last processed post ID in Upstash Redis to prevent duplicate forwarding.
- Uses the Telegram Bot API to publish to the destination channel.
- Protects the sync endpoint with a bearer secret.
- The first sync initializes the cursor and does not copy historical posts.

**Known limitations:** video, audio, and document forwarding are not implemented yet. Telegram's public preview is not an official API and its markup or availability can change. The scraper may miss posts if Telegram restricts the preview or more posts are published than remain visible between syncs.

## Environment variables

Set these in Vercel Project Settings → Environment Variables:

| Variable | Description |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Token for the existing bot. Keep secret. |
| `TELEGRAM_TARGET_CHAT_ID` | Destination channel, e.g. `@ETHIO_STUDENTS_PAGE` |
| `SOURCE_CHANNEL_USERNAME` | Public source username without `@`, e.g. `opportunity_alerts` |
| `UPSTASH_REDIS_REST_URL` | Upstash Redis REST URL |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST token |
| `CRON_SECRET` | Long random secret used to authorize scheduled sync requests |

## Scheduling

- Vercel has a daily fallback configured in `vercel.json` at 00:00 UTC (03:00 Ethiopia time). Hobby cron timing can vary within the scheduled hour.
- The GitHub Actions workflow in `.github/workflows/sync.yml` is configured to run every five minutes and can also be started manually. It requires a repository Actions secret named `CRON_SECRET` with the same value as the Vercel `CRON_SECRET` environment variable:

1. Open GitHub repository Settings → Secrets and variables → Actions.
2. Choose **New repository secret**.
3. Name: `CRON_SECRET`.
4. Use the same value as Vercel's `CRON_SECRET`. If Vercel hides the existing sensitive value, replace the Vercel `CRON_SECRET` with a new strong random value first, then enter that exact new value here.
5. Save the secret.

Do not put the secret in source code, workflow files, URLs, or commit history.

## Run locally

```bash
npm install
npm run dev
```

Call the sync endpoint with:

```bash
curl -H "Authorization: Bearer YOUR_CRON_SECRET" http://localhost:3000/api/sync
```

## Deployment

The production app is deployed at https://teleshift.vercel.app. Add the environment variables above before running the sync workflow.
