const MIN_CAPTURE_EDGE = 64;
const MAX_CAPTURE_EDGE = 4096;

const positive = (value: number, fallback: number) =>
  Number.isFinite(value) && value > 0 ? value : fallback;

export const fitRemoteCaptureSize = (
  availableWidth: number,
  availableHeight: number,
  nativeWidth: number,
  nativeHeight: number,
) => {
  const width = positive(nativeWidth, 720);
  const height = positive(nativeHeight, 1280);
  const fitScale = Math.min(
    1,
    MAX_CAPTURE_EDGE / width,
    MAX_CAPTURE_EDGE / height,
    positive(availableWidth, MIN_CAPTURE_EDGE) / width,
    positive(availableHeight, MIN_CAPTURE_EDGE) / height,
  );
  const protocolScale = Math.max(
    MIN_CAPTURE_EDGE / width,
    MIN_CAPTURE_EDGE / height,
  );
  const scale = Math.min(1, Math.max(fitScale, protocolScale));

  return {
    width: Math.min(MAX_CAPTURE_EDGE, Math.round(width * scale)),
    height: Math.min(MAX_CAPTURE_EDGE, Math.round(height * scale)),
  };
};
