import { webhooks } from "@trigger.dev/sdk";
import type { FirecrawlPageEvent } from "../lib/changelog";

// Placeholder for GitHub release webhooks (no subscriber wired up yet).
export const github = webhooks.endpoint.define({
  id: "github",
  source: webhooks.github(),
});

export const firecrawl = webhooks.endpoint.define({
  id: "firecrawl",
  source: webhooks.firecrawl<FirecrawlPageEvent>(),
});
