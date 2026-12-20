import assert from "node:assert/strict";
import test from "node:test";

import {
  summarizeRssTrend,
  validSoakSummary,
} from "./soak-observability.mjs";

const valid = {
  outcome: "pass",
  releaseId: "p6-cutover-58e310b6",
  artifactSha256:
    "a98b36faf9ece031d05d7067bfc690ee71f6200fc1e324cd09ad969cb051f40a",
  opsBundleId: "p6-ops-b752ebf4",
  opsArtifactSha256:
    "71cb5c904b37add827829d6f4a5aef51a9a86082dfc7f8c6019f4771b775b7b3",
  durationHours: 24,
  intervalSeconds: 60,
  samples: 1440,
  failures: 0,
  rssBounded: true,
  slopeBytesPerHour: 1024,
  rssSlopeLimitBytesPerHour: 2 * 1024 * 1024,
  rssSlopeBounded: true,
};

test("accepts a complete passing summary for the expected identity", () => {
  assert.equal(
    validSoakSummary(valid, {
      durationHours: 24,
      releaseId: valid.releaseId,
      artifactSha256: valid.artifactSha256,
      opsBundleId: valid.opsBundleId,
      opsArtifactSha256: valid.opsArtifactSha256,
    }),
    true,
  );
});

test("rejects incomplete, failed, or stale-identity summaries", () => {
  const expected = {
    durationHours: 24,
    releaseId: valid.releaseId,
    artifactSha256: valid.artifactSha256,
    opsBundleId: valid.opsBundleId,
    opsArtifactSha256: valid.opsArtifactSha256,
  };
  assert.equal(validSoakSummary({ ...valid, samples: 1367 }, expected), false);
  assert.equal(validSoakSummary({ ...valid, failures: 1 }, expected), false);
  assert.equal(
    validSoakSummary({ ...valid, rssBounded: false }, expected),
    false,
  );
  assert.equal(
    validSoakSummary(
      {
        ...valid,
        slopeBytesPerHour: 3 * 1024 * 1024,
        rssSlopeBounded: false,
      },
      expected,
    ),
    false,
  );
  assert.equal(
    validSoakSummary(
      { ...valid, rssSlopeLimitBytesPerHour: undefined },
      expected,
    ),
    false,
  );
  assert.equal(
    validSoakSummary({ ...valid, opsBundleId: "p6-ops-00000000" }, expected),
    false,
  );
});

test("bounds both RSS range and regression-projected window growth", () => {
  const mib = 1024 * 1024;
  const hour = 60 * 60 * 1000;
  const flatWithGc = summarizeRssTrend(
    [128, 129, 117, 121].map((rss, index) => ({
      at: index * hour,
      rss: rss * mib,
    })),
    24,
  );
  assert.equal(flatWithGc.rssBounded, true);
  assert.equal(flatWithGc.rssSlopeBounded, true);

  const linear = summarizeRssTrend(
    Array.from({ length: 7 }, (_, index) => ({
      at: index * hour,
      rss: (128 + index * 4) * mib,
    })),
    24,
  );
  assert.equal(linear.rssBounded, true);
  assert.ok(Math.abs(linear.slopeBytesPerHour - 4 * mib) < 0.001);
  assert.equal(linear.rssSlopeBounded, false);
});
