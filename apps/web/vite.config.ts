import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

import { createDevelopmentProxy } from "./src/vite-proxy.js";

const apiTarget = process.env.REDROID_WEB_API_TARGET ?? "http://127.0.0.1:3000";
const apiOrigin =
  process.env.REDROID_WEB_API_ORIGIN ?? new URL(apiTarget).origin;
const apiHost = process.env.REDROID_WEB_API_HOST;
const httpsKeyPath = process.env.REDROID_WEB_HTTPS_KEY;
const httpsCertificatePath = process.env.REDROID_WEB_HTTPS_CERT;

if (
  (httpsKeyPath && !httpsCertificatePath) ||
  (!httpsKeyPath && httpsCertificatePath)
)
  throw new Error(
    "REDROID_WEB_HTTPS_KEY and REDROID_WEB_HTTPS_CERT must be set together",
  );

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  build: { outDir: "dist/web", emptyOutDir: true },
  server: {
    https:
      httpsKeyPath && httpsCertificatePath
        ? {
            key: readFileSync(httpsKeyPath),
            cert: readFileSync(httpsCertificatePath),
          }
        : undefined,
    proxy: createDevelopmentProxy({
      target: apiTarget,
      origin: apiOrigin,
      host: apiHost,
    }),
  },
});
