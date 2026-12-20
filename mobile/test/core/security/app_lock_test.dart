import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/security/app_lock.dart';
import 'package:redroid_mobile/core/security/watermark.dart';

void main() {
  test('locks on a cold start and after the idle limit', () {
    const Duration idle = Duration(minutes: 5);
    expect(
      shouldLock(
        enabled: true,
        coldStart: true,
        background: Duration.zero,
        idle: idle,
      ),
      isTrue,
    );
    expect(
      shouldLock(enabled: true, coldStart: false, background: idle, idle: idle),
      isTrue,
    );
    expect(
      shouldLock(
        enabled: true,
        coldStart: false,
        background: const Duration(minutes: 4, seconds: 59),
        idle: idle,
      ),
      isFalse,
    );
    expect(
      shouldLock(
        enabled: false,
        coldStart: true,
        background: const Duration(hours: 1),
        idle: idle,
      ),
      isFalse,
    );
  });

  testWidgets('the watermark ignores pointers so the listener receives them', (
    WidgetTester tester,
  ) async {
    var taps = 0;
    await tester.pumpWidget(
      Directionality(
        textDirection: TextDirection.ltr,
        child: SizedBox(
          width: 200,
          height: 400,
          child: Stack(
            children: <Widget>[
              Listener(
                behavior: HitTestBehavior.opaque,
                onPointerDown: (PointerDownEvent event) => taps += 1,
                child: const SizedBox.expand(),
              ),
              const WatermarkLayer(label: 'ada · 2026-09-26 23:40'),
            ],
          ),
        ),
      ),
    );
    await tester.tapAt(const Offset(20, 20));
    expect(taps, 1);
    expect(find.byType(IgnorePointer), findsOneWidget);
  });
}
