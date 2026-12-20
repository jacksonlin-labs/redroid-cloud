import { PlatformError } from "../auth/errors.js";

const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.internal",
  "kubernetes",
  "kubernetes.default",
  "kubernetes.default.svc",
]);

const inRange = (ip: number, network: number, bits: number): boolean => {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ip & mask) === (network & mask);
};

export const parseIpv4 = (host: string): number | null => {
  if (/^\d+$/.test(host)) {
    const value = Number(host);
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff)
      return null;
    return value >>> 0;
  }
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const octets = match.slice(1).map((part) => Number(part));
  if (octets.some((octet) => octet > 255)) return null;
  return (
    (((octets[0] ?? 0) << 24) |
      ((octets[1] ?? 0) << 16) |
      ((octets[2] ?? 0) << 8) |
      (octets[3] ?? 0)) >>>
    0
  );
};

export const isPrivateIpv4 = (ip: number): boolean =>
  inRange(ip, 0x00000000, 8) ||
  inRange(ip, 0x0a000000, 8) ||
  inRange(ip, 0x7f000000, 8) ||
  inRange(ip, 0xa9fe0000, 16) ||
  inRange(ip, 0xac100000, 12) ||
  inRange(ip, 0xc0a80000, 16) ||
  inRange(ip, 0x64400000, 10) ||
  inRange(ip, 0xe0000000, 4);

const isPrivateIpv6 = (host: string): boolean => {
  const lowered = host.toLowerCase();
  if (lowered === "::" || lowered === "::1") return true;
  if (lowered.startsWith("fc") || lowered.startsWith("fd")) return true;
  if (lowered.startsWith("fe80:")) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(lowered);
  if (mapped?.[1]) {
    const ip = parseIpv4(mapped[1]);
    return ip !== null && isPrivateIpv4(ip);
  }
  return false;
};

/** An IPv4 range an operator lets webhooks reach despite being private. */
export type AllowedCidr = { network: number; bits: number; text: string };

const LINK_LOCAL = { network: 0xa9fe0000, bits: 16 };

/**
 * REDROID_CLOUD_WEBHOOK_ALLOWED_PRIVATE_CIDRS: comma-separated IPv4 CIDRs a
 * webhook may target although they are private (a LAN test receiver). Empty
 * by default. Link-local (cloud metadata) and anything wider than /8 are
 * refused, and a malformed entry fails startup rather than being skipped.
 */
export const parseAllowedPrivateCidrs = (
  raw: string | undefined,
): AllowedCidr[] => {
  if (!raw || raw.trim() === "") return [];
  return raw.split(",").map((entry) => {
    const text = entry.trim();
    const match = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(text);
    const network = match ? parseIpv4(match[1] ?? "") : null;
    const bits = match ? Number(match[2]) : NaN;
    if (network === null || !Number.isInteger(bits) || bits < 8 || bits > 32)
      throw new Error(`回调内网白名单项无效：${text}（需要 a.b.c.d/8–32）`);
    if (
      inRange(network, LINK_LOCAL.network, LINK_LOCAL.bits) ||
      inRange(LINK_LOCAL.network, network, bits)
    )
      throw new Error(`回调内网白名单不得包含链路本地地址段：${text}`);
    return { network, bits, text };
  });
};

export const isBlockedWebhookHost = (
  hostname: string,
  allowed: readonly AllowedCidr[] = [],
): boolean => {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (BLOCKED_HOSTS.has(host) || host.endsWith(".localhost")) return true;
  const ipv4 = parseIpv4(host);
  if (ipv4 !== null)
    return (
      isPrivateIpv4(ipv4) &&
      !allowed.some((cidr) => inRange(ipv4, cidr.network, cidr.bits))
    );
  if (host.includes(":")) return isPrivateIpv6(host);
  return false;
};

export const assertPublicWebhookUrl = (
  raw: string,
  allowed: readonly AllowedCidr[] = [],
): URL => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PlatformError("VALIDATION_FAILED", "回调地址不是合法 URL", 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new PlatformError(
      "VALIDATION_FAILED",
      "回调地址只允许 http 或 https",
      400,
    );
  if (url.username || url.password)
    throw new PlatformError(
      "VALIDATION_FAILED",
      "回调地址不得带用户名或密码",
      400,
    );
  if (isBlockedWebhookHost(url.hostname, allowed))
    throw new PlatformError(
      "ENDPOINT_NOT_ALLOWED",
      "回调地址禁止指向内网地址段",
      400,
    );
  return url;
};

export type DnsLookup = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;

export const assertResolvedWebhookTarget = async (
  url: URL,
  lookup: DnsLookup,
  allowed: readonly AllowedCidr[] = [],
): Promise<void> => {
  assertPublicWebhookUrl(url.toString(), allowed);
  if (parseIpv4(url.hostname.replace(/^\[|\]$/g, "")) !== null) return;
  if (url.hostname.includes(":")) return;
  const records = await lookup(url.hostname);
  if (records.length === 0)
    throw new PlatformError("ENDPOINT_NOT_ALLOWED", "回调地址无法解析", 400);
  for (const record of records) {
    if (isBlockedWebhookHost(record.address, allowed))
      throw new PlatformError(
        "ENDPOINT_NOT_ALLOWED",
        "回调地址禁止指向内网地址段",
        400,
      );
  }
};
