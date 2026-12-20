-- Whether an image carries the identity layer built by third_party/redroid/.
--
-- It cannot be inferred: the layer is three files inside the image, and the
-- Controller only ever sees a digest. So an operator states it when cataloguing
-- the image, the same way they state its Android release.
--
-- Defaulting to 0 is the safe direction. A profile needing the layer is refused
-- on an image not marked as having it, which fails toward "this instance did
-- not boot" rather than "this instance booted claiming to be a Pixel while
-- reporting redroid14_x86_64 for half its properties".
ALTER TABLE images
    ADD COLUMN has_identity_layer INTEGER NOT NULL DEFAULT 0
    CHECK(has_identity_layer IN (0, 1));
