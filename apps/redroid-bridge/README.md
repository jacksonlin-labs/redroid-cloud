# STF Bridge skeleton

The Bridge runs on Node 22, the same runtime as the platform services
(`/opt/redroid-cloud/runtime/node`), and only consumes the versioned REST contracts
from `@redroid/redroid-contract`. Its production bundle is self-contained and must not
reuse the platform's `node_modules` tree. `pnpm run check:bridge` is the Bridge
runtime gate.

Phase 0 does not implement REST calls, screen streaming, input, worker channels, or
RethinkDB access.
