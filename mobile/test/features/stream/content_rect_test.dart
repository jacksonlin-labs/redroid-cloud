import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/session/control_page.dart';
import 'package:redroid_mobile/features/stream/video_surface.dart';

void main() {
  test('a portrait video is centered inside a landscape view', () {
    final Rect rect = contentRect(
      view: const Size(800, 400),
      video: const Size(1080, 2400),
    );

    expect(rect, const Rect.fromLTWH(310, 0, 180, 400));
  });

  test('video orientation follows the cloud phone', () {
    expect(orientationsForVideo(2400, 1080), <DeviceOrientation>[
      DeviceOrientation.landscapeLeft,
      DeviceOrientation.landscapeRight,
    ]);
    expect(orientationsForVideo(1080, 2400), <DeviceOrientation>[
      DeviceOrientation.portraitUp,
    ]);
  });
}
