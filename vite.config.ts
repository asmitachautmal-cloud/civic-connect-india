import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { loadEnv } from "vite";

// Make ignored .env values available to server-only process.env reads in local dev.
// They are not added to Vite client defines or exposed as VITE_ variables.
const mode = process.argv.includes("build") ? "production" : "development";
Object.assign(process.env, loadEnv(mode, process.cwd(), ""));

export default defineConfig({
  tanstackStart: {
    server: { entry: "server" },
  },
  vite: {
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: false,
        },
      },
    },
  },
  nitro: {
    preset: "vercel",
  },
});

