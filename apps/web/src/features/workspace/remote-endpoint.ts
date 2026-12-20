/**
 * The platform's reconciler closes the remote ADB endpoint when its window
 * lapses, with no message to the workspace when it does, so the panel runs its
 * own clock off the `expiresAt` the platform reports. There is no constant here
 * on purpose: the lifetime is the `control.adb-lease` setting, and a hard-coded
 * copy would drift the moment an operator changed it. A 「永久」 endpoint has
 * no clock at all.
 */

export const remoteEndpointRemainingMs = (
  expiresAt: string,
  now: number,
): number => {
  const deadline = new Date(expiresAt).valueOf();
  if (!Number.isFinite(deadline)) return 0;
  return Math.max(0, deadline - now);
};

/**
 * `mm:ss`, rounded up so the label only reads 00:00 once it is really gone.
 * Past an hour it grows an `h:mm:ss` field rather than counting to `480:00` —
 * the endpoint is allowed to last a working day now.
 */
export const countdownLabel = (remainingMs: number): string => {
  const total = Math.ceil(Math.max(0, remainingMs) / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const tail = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  return hours > 0 ? `${hours}:${tail}` : tail;
};
