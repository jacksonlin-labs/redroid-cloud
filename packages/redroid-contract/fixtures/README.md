# STF contract fixtures

Fixtures are versioned by STF release and split by transport. Phase 0 contains REST
normalization examples. Phase 4 adds source-frozen worker control shapes without
committing screen frames, clipboard content, keyboard text, APK bytes, or Shell I/O.

Rules:

- Capture from an isolated or explicitly authorized read-only probe.
- Preserve response shape and business errors, including 403/404/409/503/timeout.
- Replace real user identity, token, group ID, device note, host, and secrets.
- Keep loopback serials only when they are non-secret protocol identifiers.
- Record capture date, STF tag, endpoint, redaction fields, and raw SHA-256 in the
  adjacent manifest before committing.
- Never add Authorization headers, access tokens, cookies, screen frames, clipboard,
  Shell output, Logcat contents, or private keys.

Provenance directories are explicit:

- Existing `rest/devices` and `rest/groups` examples are synthetic normalized
  structures and are not live evidence.
- `rest/live-redacted/raw` contains field-redacted STF wire responses. Their
  manifest records the SHA-256 of the unredacted root-only capture, not a claim
  that the committed file is byte-identical to it.
- `rest/live-redacted/normalized` contains adapter-oriented output derived from
  the authorized live capture.
- `v3.7.9/manifest.json#frozenSourceDigests` pins upstream source files that are
  patched by the Phase 4 derived image. The image build also requires every
  reviewed source fragment to match exactly once and fails closed on drift.
