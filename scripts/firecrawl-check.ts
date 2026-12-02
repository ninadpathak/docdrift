import { changelogUrl } from "../src/lib/config";
import { startBatchScrape } from "../src/lib/firecrawl";

const api = process.env.TRIGGER_API_URL ?? "https://api.trigger.dev";
const res = await fetch(`${api}/api/v1/webhooks/endpoints/firecrawl`, {
  headers: { Authorization: `Bearer ${process.env.TRIGGER_SECRET_KEY}` },
});
if (!res.ok) {
  throw new Error(`Could not look up the firecrawl webhook endpoint: ${res.status}. Check TRIGGER_SECRET_KEY and run \`npm run dev\` first.`);
}
const { url } = (await res.json()) as { url: string };

const id = await startBatchScrape(changelogUrl(), url);
console.log("firecrawl batch scrape", id);
