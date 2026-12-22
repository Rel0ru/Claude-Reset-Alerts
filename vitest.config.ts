import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      remoteBindings: false,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("migrations"),
          ALERT_EMAIL: "me@example.com",
          ALERT_PHONE: "+15550100",
          INKBOX_KEY: "key",
          IMESSAGE_RECONNECT: "Text connect to turn texts back on.",
        },
      },
    })),
  ],
});
