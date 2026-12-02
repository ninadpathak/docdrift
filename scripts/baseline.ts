import { fetchChangelog } from "../src/lib/changelog";
import { baseline } from "../src/lib/state";
baseline(await fetchChangelog());
console.log("baseline saved");
