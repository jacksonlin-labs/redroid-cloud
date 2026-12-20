/**
 * Vendor Ed25519 public key. The matching private key is not in this
 * repository; `scripts/license/sign-license.mjs` signs with a key the vendor
 * holds, and tests generate a fresh pair at runtime.
 *
 * Rotated 2026-09-29: nobody held the private half of the MC-T7 key, so no
 * license could be issued. The private key lives on the vendor machine at
 * ~/.config/redroid-cloud/license-vendor-ed25519.pem (mode 0600).
 */
export const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAd7ZDZGoU+wVE/aM3WAh9guxyVlmq77ujFTgPKvl3aQE=
-----END PUBLIC KEY-----
`;
