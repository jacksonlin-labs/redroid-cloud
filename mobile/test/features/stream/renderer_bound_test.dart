import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/stream/webrtc_client.dart';

void main() {
  testWidgets('the video view is rebuilt when the renderer changes', (
    WidgetTester tester,
  ) async {
    // RTCVideoView decides Texture vs placeholder only when it is built. On
    // LAN a stream reopened on a mounted control page kept its placeholder:
    // black video after "继续" and after a quality switch.
    final ValueNotifier<Object?> renderer = ValueNotifier<Object?>(false);
    int builds = 0;
    await tester.pumpWidget(
      Directionality(
        textDirection: TextDirection.ltr,
        child: RendererBound(
          renderer: renderer,
          builder: () {
            builds += 1;
            return Text(renderer.value == true ? 'texture' : 'placeholder');
          },
        ),
      ),
    );
    expect(find.text('placeholder'), findsOneWidget);

    renderer.value = true; // the track arrived and renderVideo flipped
    await tester.pump();

    expect(find.text('texture'), findsOneWidget);
    expect(builds, 2);
  });
}
