/**
 * The `adb-key.confirmation-required` event, as the workspace dialog uses it.
 *
 * The legacy device backend (being retired) sends only a fingerprint and a
 * title, so the user pastes the public key.
 * The native remote-ADB relay (SR-T26) also sends the key itself and the
 * client's address; the dialog then shows them read-only and the user only
 * allows or denies (02 §3).
 */

export interface AdbKeyChallenge {
  fingerprint: string;
  title: string;
  /** Present from the native relay: the key's base64, prefilled read-only. */
  publicKey?: string;
  remoteAddress?: string;
}

const FINGERPRINT = /^(?:[a-f0-9]{2}:){15}[a-f0-9]{2}$/i;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Null when the payload is not a well-formed confirmation request. */
export const adbKeyChallengeFrom = (
  payload: unknown,
): AdbKeyChallenge | null => {
  if (typeof payload !== "object" || payload === null) return null;
  const { fingerprint, title, publicKey, remoteAddress } = payload as Record<
    string,
    unknown
  >;
  if (typeof fingerprint !== "string" || !FINGERPRINT.test(fingerprint))
    return null;
  if (typeof title !== "string" || !title.trim() || title.length > 128)
    return null;
  const challenge: AdbKeyChallenge = { fingerprint, title: title.trim() };
  if (
    typeof publicKey === "string" &&
    publicKey.length <= 1024 &&
    BASE64.test(publicKey)
  )
    challenge.publicKey = publicKey;
  if (
    typeof remoteAddress === "string" &&
    remoteAddress.length > 0 &&
    remoteAddress.length <= 64
  )
    challenge.remoteAddress = remoteAddress;
  return challenge;
};
