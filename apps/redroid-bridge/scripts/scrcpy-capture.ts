/**
 * LAN capture for scrcpy v4.1 video/audio fixtures (MB-T4).
 *
 * tsconfig only compiles `src/`, so this file is bundled with the bridge's
 * existing esbuild (same as `bundle.mjs`) before it is copied to the host:
 *
 *   cd apps/redroid-bridge
 *   pnpm exec esbuild scripts/scrcpy-capture.ts --bundle --platform=node --format=esm --target=node22 --outfile=dist/scrcpy-capture.js
 *   scp dist/scrcpy-capture.js <redroid-host>:/tmp/scrcpy-capture.js
 *   scp ../../third_party/scrcpy/scrcpy-server-v4.1 <redroid-host>:/tmp/scrcpy-server-v4.1
 *
 * On the host (read-only; does not change running services):
 *
 *   /opt/redroid-cloud/runtime/node/bin/node /tmp/scrcpy-capture.js \
 *     --serial 127.0.0.1:<port> \
 *     --jar /tmp/scrcpy-server-v4.1 \
 *     --out /tmp/scrcpy-fixtures
 */

import { runScrcpyCaptureCli } from "../src/scrcpy-session.js";

const code = await runScrcpyCaptureCli(process.argv.slice(2), process.env);
process.exit(code);
