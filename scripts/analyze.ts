import { tasks } from "@trigger.dev/sdk";
import { readChangelog } from "../src/lib/state";
import type { analyzeChangelogEntry } from "../src/trigger/drift-agent";

const entries = readChangelog();
if (!entries) throw new Error("No saved changelog. Run: npm run fetch-changelog");
for (const slug of process.argv.slice(2)) {
  const entry = entries.find((e) => e.slug === slug);
  if (!entry) throw new Error(`No entry ${slug}`);
  const run = await tasks.trigger<typeof analyzeChangelogEntry>("analyze-changelog-entry", entry);
  console.log(slug, run.id);
}
