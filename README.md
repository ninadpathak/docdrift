# DocDrift

Monitors a product changelog, finds docs pages affected by each release, verifies proposed sentence edits, and pauses for human approval in a local review UI. Built with Trigger.dev, Firecrawl, and the Vercel AI SDK.

## Quick start

Requires Node.js >= 20.12.

```bash
./install.sh
```

`install.sh` checks your Node version, installs dependencies, creates `.env` from `.env.example` (if missing), runs `npm run typecheck` and `npm test`, builds sample demo fixtures, and offers to open the no-API-key review UI in your browser.

Fill in `.env` with your API keys and target site URLs:

```bash
DOCDRIFT_SITE_DOMAIN=acme.dev
DOCDRIFT_DOCS_URL=https://docs.acme.dev       # supports subdomains or subpaths like https://acme.dev/docs
DOCDRIFT_CHANGELOG_URL=https://acme.dev/changelog
# DOCDRIFT_PRODUCT_NAME=Acme                  # optional display name (defaults to DOCDRIFT_SITE_DOMAIN)

OPENAI_API_KEY=...
# OPENAI_MODEL=gpt-6.2-sol
FIRECRAWL_API_KEY=...
FIRECRAWL_WEBHOOK_SECRET=...
TRIGGER_SECRET_KEY=...
TRIGGER_PROJECT_REF=proj_...
```

## Run locally

Keep the Trigger.dev dev worker and review UI running in separate terminals:

```bash
# Terminal 1: Trigger.dev dev worker
npm run dev

# Terminal 2: Local review UI (http://localhost:4310, loopback only)
npm run review
```

### Set up the Firecrawl webhook

1. Run `npm run dev` once so Trigger.dev creates the hosted `firecrawl` endpoint.
2. Copy your webhook signing secret from the Firecrawl dashboard (`Settings > Advanced`) into `.env` as `FIRECRAWL_WEBHOOK_SECRET`.
3. Store it on the Trigger.dev endpoint:
   ```bash
   npx trigger.dev webhooks set-secret firecrawl --from-env FIRECRAWL_WEBHOOK_SECRET -e dev
   ```
4. Trigger a check from Terminal 3:
   ```bash
   npm run firecrawl-check
   ```

You can also run the check directly or analyze a single release by slug:

```bash
npm run fetch-changelog     # fetch and save out/changelog.json
npm run check               # compare changelog against out/state.json and queue new entries
npm run analyze -- <slug>   # analyze one entry by slug
```

When `out/state.json` is missing on a fresh folder, the first check saves the current changelog as the baseline so it does not analyze your entire release history.

## Triggers

| Trigger | Status | Details |
|---|---|---|
| `daily-changelog-check` | Working | Daily cron at 06:00 UTC |
| `firecrawl-changelog-scraped` | Working | One-page Firecrawl batch scrape via `npm run firecrawl-check`, verified with `X-Firecrawl-Signature` |
| `github` endpoint | Placeholder | Declared in `src/trigger/endpoints.ts`, no subscriber wired up yet |

## Try the UI without API keys

```bash
npm run demo -- /tmp/docdrift-demo
DOCDRIFT_OUT=/tmp/docdrift-demo DOCDRIFT_DEMO=1 npx tsx scripts/review-server.ts
```

## Notes

- **Each release is read once:** a check only queues changelog entries whose slug is not in `out/state.json` yet, so an analyzed release is never read again (later edits to it are ignored). Entry pages and each bullet's result are saved in `out/cache/` without expiry, so re-analyzing an entry reuses them and spends no credits; only items that failed are redone. Changing `PROMPT_VERSION` in `src/lib/agent.ts` redoes every item. Firecrawl rate limits (429) are waited out and retried.
- **Decisions:** the review UI records each decision in `out/analysis/<slug>.json` when you send it, then resumes the waiting run. A decision still counts if that run was cancelled, for example by restarting `npm run dev`.
- **Local dev only for now:** State and caches are stored on disk under `out/` (override with `DOCDRIFT_OUT`). Move `src/lib/state.ts` and `src/lib/cache.ts` to a database before deploying to Trigger.dev cloud workers.
- **Observability:** `@ai-sdk/otel` is registered in `src/trigger/drift-agent.ts` so AI SDK 7 model and tool spans show up inline in Trigger.dev run traces.
- **License:** Apache 2.0
