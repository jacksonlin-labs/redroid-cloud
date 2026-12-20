// Repeatable first-frame bench. "First frame" is the picture time minus the
// connect tap (SessionCoordinator.tapAt), not the signaling answer.
//
//   flutter test integration_test/bench_test.dart -d <device id> \
//     --no-uninstall --dart-define=BENCH_RUNS=20
//
// Prints one JSON object: first-frame samples, p50, p95, the PING/PONG RTT
// p50/p95 over all runs, and the inbound bitrate of a static screen per run.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import 'package:redroid_mobile/app.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/main.dart' as app;

const int benchRuns = int.fromEnvironment('BENCH_RUNS', defaultValue: 20);

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('first frame from tap, N runs', (WidgetTester tester) async {
    if (benchRuns < 1) {
      fail('BENCH_RUNS must be >= 1');
    }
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

    // --dart-define=SMOKE_DEVICE=<display name> picks a device; otherwise the
    // first idle one (any UI language: the card with a success-tone pill).
    const String wanted = String.fromEnvironment('SMOKE_DEVICE');
    final Finder card = wanted.isEmpty
        ? find.byWidgetPredicate(
            (Widget widget) =>
                widget is StatusPill && widget.tone == StatusTone.success,
          )
        : find.text(wanted);
    final Finder connect = find.byKey(const Key('detail-primary'));
    final List<int> samplesMs = <int>[];
    final List<int> kbps = <int>[];
    for (int run = 0; run < benchRuns; run++) {
      // 2.0: the card opens the detail page, whose primary button connects.
      // A tap that lands while the list is refreshing can be lost; retry.
      for (int attempt = 0; connect.evaluate().isEmpty; attempt++) {
        if (attempt == 3) fail('detail page did not open, run $run');
        await _until(
          tester,
          'device $wanted run $run',
          () => card.evaluate().isNotEmpty,
          timeout: const Duration(seconds: 60),
        );
        await tester.tap(card.first);
        await _wait(tester, const Duration(seconds: 2));
      }
      await _until(
        tester,
        'previous session gone run $run',
        () => _view(tester).snapshot.phase != SessionPhase.streaming,
      );
      // A tap that lands while the detail page is still settling is lost:
      // no control session is requested at all. Tap again until one starts.
      for (int attempt = 0; ; attempt++) {
        await tester.tap(connect);
        final bool started = await _within(
          tester,
          const Duration(seconds: 5),
          () => _starting.contains(_view(tester).snapshot.phase),
        );
        if (started) break;
        if (attempt == 2) fail('connect never started, run $run');
      }
      await _until(
        tester,
        'first picture run $run',
        // firstFrameFromTap keeps the previous session's value until the new
        // picture arrives; streaming is only reached by this run's session.
        () =>
            _view(tester).snapshot.phase == SessionPhase.streaming &&
            _view(tester).firstFrameFromTap != null,
        timeout: const Duration(seconds: 40),
      );
      final int sample = _view(tester).firstFrameFromTap!.inMilliseconds;
      if (find.byKey(const Key('coach-skip')).evaluate().isNotEmpty) {
        await tester.tap(find.byKey(const Key('coach-skip')));
      }
      // PING/PONG every second; the inbound bitrate needs two stats ticks.
      // The cloud phone sits on its home screen: a static picture.
      await _wait(tester, const Duration(seconds: 4));
      final int rate = _view(tester).debug.kbps;
      samplesMs.add(sample);
      kbps.add(rate);
      debugPrint('BENCH run $run: first frame $sample ms, static $rate kbps');
      final ProviderContainer container = ProviderScope.containerOf(
        tester.element(find.byType(RedroidApp)),
      );
      await container.read(sessionControllerProvider.notifier).release();
      await _until(
        tester,
        'back on the list run $run',
        () =>
            _view(tester).snapshot.phase != SessionPhase.streaming &&
            find.byKey(const Key('devices-view-toggle')).evaluate().isNotEmpty,
      );
      await _wait(tester, const Duration(seconds: 1));
    }

    final Map<String, Object> report = <String, Object>{
      'metric': 'firstFrameFromTap',
      'runs': benchRuns,
      'samplesMs': samplesMs,
      // Every PONG of every run (DebugStats keeps them for the App's life).
      'rttP50': _view(tester).debug.rttP50,
      'rttP95': _view(tester).debug.rttP95,
      'staticKbps': kbps,
      'p50': _percentile(samplesMs, 50),
      'p95': _percentile(samplesMs, 95),
    };
    debugPrint(jsonEncode(report));
  });
}

int _percentile(List<int> samples, int percent) {
  final List<int> ordered = List<int>.of(samples)..sort();
  final int index = ((percent * ordered.length) / 100).ceil() - 1;
  final int safe = index < 0 ? 0 : index;
  return ordered[safe];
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
