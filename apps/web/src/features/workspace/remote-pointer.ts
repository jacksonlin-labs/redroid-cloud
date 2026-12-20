export type ScreenRotation = 0 | 90 | 180 | 270;

type PointerRect = Pick<DOMRect, "left" | "top" | "width" | "height">;

const clamp = (value: number) => Math.max(0, Math.min(1, value));

export const allocateRemoteContact = (active: ReadonlySet<number>) => {
  for (let contact = 0; contact < 10; contact += 1)
    if (!active.has(contact)) return contact;
  return null;
};

/**
 * Maps a pointer on the visibly rotated screen back to the device's
 * normalized, unrotated display coordinate space (the legacy screen coordinate
 * contract), for an image that preserves the frame's aspect ratio.
 */
export const mapRemotePointer = (
  rect: PointerRect,
  clientX: number,
  clientY: number,
  rotation: ScreenRotation,
) => {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };

  const x = clamp((clientX - rect.left) / rect.width);
  const y = clamp((clientY - rect.top) / rect.height);

  switch (rotation) {
    case 90:
      return { x: clamp(1 - y), y: x };
    case 180:
      return { x: clamp(1 - x), y: clamp(1 - y) };
    case 270:
      return { x: y, y: clamp(1 - x) };
    default:
      return { x, y };
  }
};
