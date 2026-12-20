import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/security/secure_screen.dart';
import 'package:redroid_mobile/core/security/watermark.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockStreamHandler(SecureScreen.events, null);
  });

  test('forwards the native capture states in order', () async {
    final List<bool> seen = <bool>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockStreamHandler(
          SecureScreen.events,
          MockStreamHandler.inline(
            onListen: (Object? arguments, MockStreamHandlerEventSink events) {
              // What CaptureRelay sends for one screenshot: the initial
              // state, captured, then cleared after the hold.
              events
                ..success(false)
                ..success(true)
                ..success('ignored')
                ..success(false);
            },
          ),
        );

    SecureScreen.listen(seen.add);
    await pumpEventQueue();

    expect(seen, <bool>[false, true, false]);
  });

  test('a second listen replaces the first subscription', () async {
    int cancels = 0;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockStreamHandler(
          SecureScreen.events,
          MockStreamHandler.inline(
            onListen: (Object? arguments, MockStreamHandlerEventSink events) {
              events.success(true);
            },
            onCancel: (Object? arguments) => cancels += 1,
          ),
        );
    final List<bool> first = <bool>[];
    final List<bool> second = <bool>[];

    SecureScreen.listen(first.add);
    await pumpEventQueue();
    // _stop is static: the previous test's subscription is cancelled above.
    cancels = 0;
    SecureScreen.listen(second.add);
    await pumpEventQueue();

    expect(cancels, 1);
    expect(first, <bool>[true]);
    expect(second, <bool>[true]);
  });

  testWidgets('the shield covers the picture and shows its message', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Stack(
          children: <Widget>[
            Text('picture'),
            Positioned.fill(child: CaptureShield(message: 'hidden')),
          ],
        ),
      ),
    );

    expect(find.text('hidden'), findsOneWidget);
    expect(find.byIcon(Icons.lock_outline), findsOneWidget);
  });
}
