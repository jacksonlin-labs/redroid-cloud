import 'dart:typed_data';

import 'package:image/image.dart' as img;

const int thumbnailLongEdge = 480;
const int thumbnailJpegQuality = 70;

/// Scales a captured PNG so its long edge is at most 480 px and encodes JPEG.
Uint8List? encodeThumbnailJpeg(Uint8List png) {
  final img.Image? decoded = img.decodeImage(png);
  if (decoded == null) return null;
  final int longEdge = decoded.width > decoded.height
      ? decoded.width
      : decoded.height;
  final img.Image sized = longEdge <= thumbnailLongEdge
      ? decoded
      : decoded.width >= decoded.height
      ? img.copyResize(decoded, width: thumbnailLongEdge)
      : img.copyResize(decoded, height: thumbnailLongEdge);
  return Uint8List.fromList(
    img.encodeJpg(sized, quality: thumbnailJpegQuality),
  );
}
