import { fetchChangelog } from "../src/lib/changelog";
import { OUT, writeChangelog } from "../src/lib/state";

const entries = await fetchChangelog();
writeChangelog(entries);
console.log(`${entries.length} entries saved to ${OUT}/changelog.json`);
for (const e of entries.slice(0, 12)) console.log(`${e.date} | ${e.title} | ${e.slug}`);
