import { tasks } from "@trigger.dev/sdk";
const run = await tasks.trigger("check-for-changes", {});
console.log("check-for-changes", run.id);
