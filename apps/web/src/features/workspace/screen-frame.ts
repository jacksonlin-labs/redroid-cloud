/**
 * Binary frames on the control socket (stf-retirement 03 §5): the first byte
 * says what follows. `0x02` is binary frame v2, one H.264 packet from the
 * native screen; `0xFF` / `0x89` are a JPEG / PNG image (the legacy device
 * backend's screen, or the native screen in snapshot mode). Anything else is
 * dropped and counted.
 */

export type ScreenFormat = "image/jpeg" | "video/h264";

export type ScreenFrame =
  | {
      kind: "h264";
      config: boolean;
      key: boolean;
      width: number;
      height: number;
      pts: number;
      data: Uint8Array;
    }
  | { kind: "image"; mime: "image/jpeg" | "image/png"; data: Uint8Array }
  | { kind: "unknown" };

const V2_HEADER_BYTES = 20;

export function parseScreenFrame(buffer: ArrayBuffer): ScreenFrame {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return { kind: "unknown" };
  if (bytes[0] === 0xff)
    return { kind: "image", mime: "image/jpeg", data: bytes };
  if (bytes[0] === 0x89)
    return { kind: "image", mime: "image/png", data: bytes };
  if (bytes[0] !== 0x02 || bytes.length < V2_HEADER_BYTES)
    return { kind: "unknown" };
  const view = new DataView(buffer);
  const flags = view.getUint8(1);
  return {
    kind: "h264",
    config: (flags & 0x01) !== 0,
    key: (flags & 0x02) !== 0,
    width: view.getUint32(4),
    height: view.getUint32(8),
    // Microseconds; a Number keeps 2^53 µs, about 285 years of uptime.
    pts: Number(view.getBigUint64(12)),
    data: bytes.subarray(V2_HEADER_BYTES),
  };
}

const hex2 = (value: number) =>
  value.toString(16).padStart(2, "0").toUpperCase();

/**
 * `avc1.PPCCLL` from the SPS (NAL type 7) in an Annex-B config packet:
 * profile_idc, the constraint byte and level_idc right after the NAL header.
 * Null when there is no complete SPS.
 */
export function avcCodecFromConfig(config: Uint8Array): string | null {
  for (let index = 0; index + 3 < config.length; index += 1) {
    const three =
      config[index] === 0 && config[index + 1] === 0 && config[index + 2] === 1;
    if (!three) continue;
    const header = index + 3;
    if (header + 3 >= config.length) return null;
    if ((config[header]! & 0x1f) !== 7) continue;
    return `avc1.${hex2(config[header + 1]!)}${hex2(config[header + 2]!)}${hex2(config[header + 3]!)}`;
  }
  return null;
}

/** What `VideoDecoder.isConfigSupported` answers, or null without WebCodecs. */
export type H264Support = (codec: string) => Promise<boolean>;

/** The baseline the bridge's scrcpy profile produces (01 §5.4). */
export const PROBE_CODEC = "avc1.42E01F";

export const browserH264Support = (): H264Support | null => {
  const decoder = (globalThis as { VideoDecoder?: typeof VideoDecoder })
    .VideoDecoder;
  if (typeof decoder?.isConfigSupported !== "function") return null;
  return async (codec) => {
    try {
      return (await decoder.isConfigSupported({ codec })).supported === true;
    } catch {
      return false;
    }
  };
};

/**
 * 01 §5.4: h264 when the bridge offers it and this browser decodes it, else
 * jpeg when offered, else nothing (the screen cannot be shown). A bridge that
 * does not send `screenFormats` only streams jpeg.
 */
export async function negotiateScreenFormat(
  offered: unknown,
  support: H264Support | null,
): Promise<ScreenFormat | null> {
  const formats: ScreenFormat[] = Array.isArray(offered)
    ? offered.filter(
        (format): format is ScreenFormat =>
          format === "image/jpeg" || format === "video/h264",
      )
    : ["image/jpeg"];
  if (formats.includes("video/h264") && support && (await support(PROBE_CODEC)))
    return "video/h264";
  return formats.includes("image/jpeg") ? "image/jpeg" : null;
}
