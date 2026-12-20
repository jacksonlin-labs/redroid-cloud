import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/tools/screenshot_preview.dart';

// 1×1 transparent PNG.
final Uint8List _png = Uint8List.fromList(<int>[
  0x89,
  0x50,
  0x4E,
  0x47,
  0x0D,
  0x0A,
  0x1A,
  0x0A,
  0x00,
  0x00,
  0x00,
  0x0D,
  0x49,
  0x48,
  0x44,
  0x52,
  0x00,
  0x00,
  0x00,
  0x01,
  0x00,
  0x00,
  0x00,
  0x01,
  0x08,
  0x06,
  0x00,
  0x00,
  0x00,
  0x1F,
  0x15,
  0xC4,
  0x89,
  0x00,
  0x00,
  0x00,
  0x0D,
  0x49,
  0x44,
  0x41,
  0x54,
  0x78,
  0x9C,
  0x63,
  0x00,
  0x01,
  0x00,
  0x00,
  0x05,
  0x00,
  0x01,
  0x0D,
  0x0A,
  0x2D,
  0xB4,
  0x00,
  0x00,
  0x00,
  0x00,
  0x49,
  0x45,
  0x4E,
  0x44,
  0xAE,
  0x42,
  0x60,
  0x82,
]);

Future<BuildContext> _host(WidgetTester tester) async {
  late BuildContext captured;
  await tester.pumpWidget(
    MaterialApp(
      home: Builder(
        builder: (BuildContext context) {
          captured = context;
          return const Scaffold(body: SizedBox.expand());
        },
      ),
    ),
  );
  return captured;
}

void main() {
  testWidgets('flashes, previews in the corner, and leaves after 3 s', (
    WidgetTester tester,
  ) async {
    final BuildContext context = await _host(tester);
    bool shared = false;
    bool gone = false;
    unawaited(
      showScreenshotPreview(
        context,
        _png,
        shareLabel: 'share',
        onShare: () async => shared = true,
      ).then((_) => gone = true),
    );
    await tester.pump();
    expect(find.byKey(const Key('screenshot-flash')), findsOneWidget);
    expect(find.byKey(const Key('screenshot-preview')), findsOneWidget);
    // The flash is over after 120 ms; the preview stays.
    await tester.pump(const Duration(milliseconds: 150));
    final FadeTransition flash = tester.widget(
      find
          .ancestor(
            of: find.byKey(const Key('screenshot-flash')),
            matching: find.byType(FadeTransition),
          )
          .first,
    );
    expect(flash.opacity.value, 0);
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('screenshot-preview')), findsNothing);
    expect(gone, isTrue);
    expect(shared, isFalse);
  });

  testWidgets('tapping the preview shares, a swipe only dismisses', (
    WidgetTester tester,
  ) async {
    final BuildContext context = await _host(tester);
    int shares = 0;
    unawaited(
      showScreenshotPreview(
        context,
        _png,
        shareLabel: 'share',
        onShare: () async => shares += 1,
      ),
    );
    await tester.pumpAndSettle(const Duration(milliseconds: 300));
    await tester.tap(find.byKey(const Key('screenshot-preview')));
    await tester.pump();
    expect(shares, 1);
    expect(find.byKey(const Key('screenshot-preview')), findsNothing);

    unawaited(
      showScreenshotPreview(
        context,
        _png,
        shareLabel: 'share',
        onShare: () async => shares += 1,
      ),
    );
    await tester.pumpAndSettle(const Duration(milliseconds: 300));
    await tester.drag(
      find.byKey(const Key('screenshot-preview')),
      const Offset(300, 0),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('screenshot-preview')), findsNothing);
    expect(shares, 1);
  });
}
