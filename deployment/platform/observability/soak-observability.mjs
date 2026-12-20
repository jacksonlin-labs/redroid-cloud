const sha256 = /^[a-f0-9]{64}$/;

export const validSoakSummary = (summary, expected) => {
  if (!summary || typeof summary !== "object") return false;
  if (
    summary.outcome !== "pass" ||
    summary.releaseId !== expected.releaseId ||
    summary.artifactSha256 !== expected.artifactSha256 ||
    summary.opsBundleId !== expected.opsBundleId ||
    summary.opsArtifactSha256 !== expected.opsArtifactSha256 ||
    summary.durationHours !== expected.durationHours ||
    summary.failures !== 0 ||
    summary.rssBounded !== true ||
    summary.rssSlopeBounded !== true ||
    !Number.isFinite(summary.slopeBytesPerHour) ||
    !Number.isFinite(summary.rssSlopeLimitBytesPerHour) ||
    summary.rssSlopeLimitBytesPerHour <= 0 ||
    summary.slopeBytesPerHour > summary.rssSlopeLimitBytesPerHour ||
    !Number.isInteger(summary.intervalSeconds) ||
    summary.intervalSeconds < 10 ||
    !Number.isInteger(summary.samples)
  )
    return false;
  if (
    !/^(rc|p6-cutover)-[a-f0-9]{8}$/.test(expected.releaseId) ||
    !/^(rc|p6)-ops-[a-f0-9]{8}$/.test(expected.opsBundleId) ||
    !sha256.test(expected.artifactSha256) ||
    !sha256.test(expected.opsArtifactSha256)
  )
    return false;
  const minimumSamples = Math.floor(
    ((expected.durationHours * 3600) / summary.intervalSeconds) * 0.95,
  );
  return summary.samples >= minimumSamples;
};

export const summarizeRssTrend = (rssSamples, durationHours) => {
  if (!Number.isFinite(durationHours) || durationHours <= 0)
    throw new Error("durationHours must be positive");
  if (
    !Array.isArray(rssSamples) ||
    rssSamples.some(
      (sample) => !Number.isFinite(sample?.at) || !Number.isFinite(sample?.rss),
    )
  )
    throw new Error("RSS samples must contain finite at/rss values");
  const minRss = rssSamples.length
    ? Math.min(...rssSamples.map(({ rss }) => rss))
    : Number.POSITIVE_INFINITY;
  const maxRss = rssSamples.length
    ? Math.max(...rssSamples.map(({ rss }) => rss))
    : 0;
  const meanAt =
    rssSamples.reduce((sum, sample) => sum + sample.at, 0) / rssSamples.length;
  const meanRss =
    rssSamples.reduce((sum, sample) => sum + sample.rss, 0) / rssSamples.length;
  const denominator = rssSamples.reduce(
    (sum, sample) => sum + (sample.at - meanAt) ** 2,
    0,
  );
  const slopeBytesPerHour =
    rssSamples.length < 2 || denominator === 0
      ? 0
      : (rssSamples.reduce(
          (sum, sample) => sum + (sample.at - meanAt) * (sample.rss - meanRss),
          0,
        ) /
          denominator) *
        3_600_000;
  const rssGrowthLimitBytes = Math.max(64 * 1024 * 1024, minRss * 0.25);
  const rssSlopeLimitBytesPerHour = rssGrowthLimitBytes / durationHours;
  return {
    minRss,
    maxRss,
    rssGrowthBytes: maxRss - minRss,
    rssGrowthLimitBytes,
    slopeBytesPerHour,
    rssSlopeLimitBytesPerHour,
    rssBounded: rssSamples.length > 0 && maxRss - minRss <= rssGrowthLimitBytes,
    rssSlopeBounded:
      rssSamples.length > 0 && slopeBytesPerHour <= rssSlopeLimitBytesPerHour,
  };
};
