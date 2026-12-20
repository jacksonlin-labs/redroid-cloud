// RTT probe (MC-T6-fix-4): one session held for RTT_SECONDS, every PONG
// printed with its wall-clock time so the slow tail can be lined up against
// host-side events (keyframes in the bridge log, host ping to the phone).
//
//   flutter test integration_test/rtt_probe_test.dart -d <device id> \
//     --no-uninstall --dart-define=RTT_SECONDS=90 --dart-define=SMOKE_DEVICE=<name>
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import 'package:redroid_mobile/app.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/main.dart' as app;

const int rttSeconds = int.fromEnvironment('RTT_SECONDS', defaultValue: 90);

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('RTT timeline over one session', (WidgetTester tester) async {
    await app.main();
    await _until(
      tester,
      'device list',
      () => find.byKey(const Key('devices-view-toggle')).evaluate().isNotEmpty,
    );
    const String wanted = String.fromEnvironment('SMOKE_DEVICE');
    if (wanted.isEmpty) fail('pass --dart-define=SMOKE_DEVICE=<name>');
    final Finder card = find.text(wanted);
    final Finder connect = find.byKey(const Key('detail-primary'));
    for (int attempt = 0; connect.evaluate().isEmpty; attempt++) {
      if (attempt == 3) fail('detail page did not open');
      await _until(tester, 'device $wanted', () => card.evaluate().isNotEmpty);
      await tester.tap(card.first);
      await _wait(tester, const Duration(seconds: 2));
    }
    for (int attempt = 0; ; attempt++) {
      await tester.tap(connect);
      final bool started = await _within(
        tester,
        const Duration(seconds: 5),
        () => _starting.contains(_view(tester).snapshot.phase),
      );
      if (started) break;
      if (attempt == 2) fail('connect never started');
    }
    await _until(
      tester,
      'first picture',
      () =>
          _view(tester).snapshot.phase == SessionPhase.streaming &&
          _view(tester).firstFrameFromTap != null,
      timeout: const Duration(seconds: 40),
    );
    final int firstFrameAt = DateTime.now().millisecondsSinceEpoch;
    if (find.byKey(const Key('coach-skip')).evaluate().isNotEmpty) {
      await tester.tap(find.byKey(const Key('coach-skip')));
    }
    await _wait(tester, Duration(seconds: rttSeconds));
    final List<({int atMs, int rttMs})> timeline = List.of(
      _view(tester).debug.rttTimeline.where((s) => s.atMs >= firstFrameAt),
    );
    // logcat cuts a line at ~1 KB, so the samples alone do not survive a
    // long run; the summary line always does.
    final List<int> sorted = <int>[for (final s in timeline) s.rttMs]..sort();
    int quantile(double q) => sorted.isEmpty
        ? -1
        : sorted[(q * sorted.length).floor().clamp(0, sorted.length - 1)];
    debugPrint(
      'RTT_SUMMARY ${jsonEncode(<String, Object>{'firstFrameAt': firstFrameAt, 'n': sorted.length, 'p50': quantile(0.5), 'p95': quantile(0.95), 'p99': quantile(0.99), 'max': sorted.isEmpty ? -1 : sorted.last})}',
    );
    debugPrint(
      'RTT_PROBE ${jsonEncode(<String, Object>{
        'firstFrameAt': firstFrameAt,
        'samples': <List<int>>[
          for (final s in timeline) <int>[s.atMs, s.rttMs],
        ],
      })}',
    );
    final ProviderContainer container = ProviderScope.containerOf(
      tester.element(find.byType(RedroidApp)),
    );
    await container.read(sessionControllerProvider.notifier).release();
    await _wait(tester, const Duration(seconds: 2));
  });
}

SessionView _view(WidgetTester tester) {
  final ProviderContainer container = ProviderScope.containerOf(
    tester.element(find.byType(RedroidApp)),
  );
  return container.read(sessionControllerProvider);
}

const Set<SessionPhase> _starting = <SessionPhase>{
  SessionPhase.acquiring,
  SessionPhase.negotiating,
  SessionPhase.connecting,
  SessionPhase.streaming,
};

Future<bool> _within(
  WidgetTester tester,
  Duration limit,
  bool Function() ready,
) async {
  final Stopwatch waited = Stopwatch()..start();
  while (waited.elapsed < limit) {
    if (ready()) return true;
    await _wait(tester, const Duration(milliseconds: 100));
  }
  return ready();
}

Future<void> _until(
  WidgetTester tester,
  String what,
  bool Function() ready, {
  Duration timeout = const Duration(seconds: 25),
}) async {
  final Stopwatch waited = Stopwatch()..start();
  while (!ready()) {
    if (waited.elapsed > timeout) {
      fail('timed out waiting for $what');
    }
    await _wait(tester, const Duration(milliseconds: 200));
  }
}

Future<void> _wait(WidgetTester tester, Duration duration) async {
  await Future<void>.delayed(duration);
  await tester.pump();
}
