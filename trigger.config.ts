import { defineConfig } from "@trigger.dev/sdk";

try {
  process.loadEnvFile?.();
} catch {
  // .env is optional when TRIGGER_PROJECT_REF is set in the environment
}

export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF ?? "proj_xxxxxxxxxxxxxxxxxxxx",
  dirs: ["./src/trigger"],
  runtime: "node",
  maxDuration: 600,
  retries: {
    enabledInDev: false,
    default: { maxAttempts: 2 },
  },
});
