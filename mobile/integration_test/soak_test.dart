// 30-minute stream soak: a tap or swipe every 5 seconds, a sample every 60.
//
//   flutter test integration_test/soak_test.dart -d <device id> \
//     --no-uninstall --dart-define=SOAK_MINUTES=30
//
// Short acceptance run: --dart-define=SOAK_MINUTES=2
// Prints one JSON object. Fails if a pointer is still down or RSS grew
// by more than 50 MB.
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import 'package:redroid_mobile/app.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/features/session/soak_limits.dart';
import 'package:redroid_mobile/features/stream/touch_layer.dart';
import 'package:redroid_mobile/main.dart' as app;

const int soakMinutes = int.fromEnvironment('SOAK_MINUTES', defaultValue: 30);

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('stream soak', (WidgetTester tester) async {
    if (soakMinutes < 1) fail('SOAK_MINUTES must be >= 1');
    await app.main();
    await _until(tester, 'device list', () {
      if (find
              .byKey(const ValueKey<String>('login-submit'))
              .evaluate()
              .isNotEmpty ||
          find.byKey(const Key('welcome-scan')).evaluate().isNotEmpty) {
        fail('the App is not signed in on this device; sign in once first');
      }
      return find.byKey(const Key('devices-view-toggle')).evaluate().isNotEmpty;
    });

    // Any UI language: an idle card is the one with a success-tone pill.
    const String wanted = String.fromEnvironment('SMOKE_DEVICE');
    final Finder target = wanted.isEmpty
        ? find.byWidgetPredicate(
            (Widget widget) =>
                widget is StatusPill && widget.tone == StatusTone.success,
          )
        : find.text(wanted);
    await _until(tester, 'device $wanted', () => target.evaluate().isNotEmpty);
    await tester.tap(target.first);
    // 2.0: the card opens the detail page; its primary button connects.
    await _until(
      tester,
      'detail page',
      () => find.byKey(const Key('detail-primary')).evaluate().isNotEmpty,
    );
    await tester.tap(find.byKey(const Key('detail-primary')));
    await _until(
      tester,
      'first picture',
      () => _view(tester).snapshot.phase == SessionPhase.streaming,
      timeout: const Duration(seconds: 40),
    );
    await _wait(tester, const Duration(seconds: 1));
    if (find.byKey(const Key('coach-skip')).evaluate().isNotEmpty) {
      await tester.tap(find.byKey(const Key('coach-skip')));
    }

    final int rssStart = ProcessInfo.currentRss;
    final List<Map<String, int>> samples = <Map<String, int>>[];
    final Random random = Random(soakMinutes);
    final Stopwatch elapsed = Stopwatch()..start();
    final Duration limit = Duration(minutes: soakMinutes);
    Duration nextGesture = Duration.zero;
    Duration nextSample = const Duration(seconds: 60);

    while (elapsed.elapsed < limit) {
      if (_view(tester).snapshot.phase != SessionPhase.streaming) {
        fail('stream dropped at ${elapsed.elapsed.inSeconds}s');
      }
      if (elapsed.elapsed >= nextGesture) {
        await _gesture(tester, random);
        nextGesture += const Duration(seconds: 5);
      }
      if (elapsed.elapsed >= nextSample) {
        samples.add(_sample(tester, elapsed.elapsed.inSeconds));
        nextSample += const Duration(seconds: 60);
      }
      await _wait(tester, const Duration(milliseconds: 200));
    }

    samples.add(_sample(tester, elapsed.elapsed.inSeconds));
    final int pressed = _pressed(tester);
    final int rssEnd = ProcessInfo.currentRss;
    final Map<String, Object> report = <String, Object>{
      'minutes': soakMinutes,
      'rssStart': rssStart,
      'rssEnd': rssEnd,
      'rssGrowth': rssEnd - rssStart,
      'rssLimit': soakRssGrowthLimitBytes,
      'pressedPointers': pressed,
      'samples': samples,
    };
    stdout.writeln(jsonEncode(report));
    expect(pressed, 0, reason: 'a pointer was still down at the end');
    expect(
      soakRssGrowthOk(rssStart, rssEnd),
      isTrue,
      reason: 'rss grew by ${rssEnd - rssStart} bytes',
    );

    final ProviderContainer container = ProviderScope.containerOf(
      tester.element(find.byType(RedroidApp)),
    );
    await container.read(sessionControllerProvider.notifier).release();
  });
}

Map<String, int> _sample(WidgetTester tester, int elapsedSeconds) {
  return <String, int>{
    'elapsedSeconds': elapsedSeconds,
    'rss': ProcessInfo.currentRss,
    'fps': _view(tester).debug.fps,
    'pressedPointers': _pressed(tester),
  };
}

int _pressed(WidgetTester tester) {
  final Finder layer = find.byType(TouchLayer);
  if (layer.evaluate().isEmpty) return 0;
  return tester.state<TouchLayerState>(layer).pressedPointers;
}

Future<void> _gesture(WidgetTester tester, Random random) async {
  final Finder layer = find.byType(TouchLayer);
  if (layer.evaluate().isEmpty) return;
  final Offset center = tester.getCenter(layer);
  if (random.nextBool()) {
    await tester.tapAt(center);
    return;
  }
  final TestGesture drag = await tester.startGesture(center);
  final double dx = random.nextDouble() * 80 - 40;
  final double dy = random.nextDouble() * 120 - 60;
  await drag.moveBy(Offset(dx, dy));
  await drag.up();
}

SessionView _view(WidgetTester tester) {
  final ProviderContainer container = ProviderScope.containerOf(
    tester.element(find.byType(RedroidApp)),
  );
  return container.read(sessionControllerProvider);
}

Future<void> _until(
  WidgetTester tester,
  String what,
  bool Function() ready, {
  Duration timeout = const Duration(seconds: 25),
}) async {
  final Stopwatch waited = Stopwatch()..start();
  while (!ready()) {
    if (waited.elapsed > timeout) fail('timed out waiting for $what');
    await _wait(tester, const Duration(milliseconds: 200));
  }
}

Future<void> _wait(WidgetTester tester, Duration duration) async {
  await Future<void>.delayed(duration);
  await tester.pump();
}
