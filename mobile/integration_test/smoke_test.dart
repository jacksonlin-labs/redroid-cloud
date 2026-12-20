// On-device smoke test against the LAN platform. It needs an App that is
// already signed in on the device (the API token lives in the keychain /
// keystore), so it never types credentials.
//
//   flutter test integration_test/smoke_test.dart -d <device id> --no-uninstall
//
// Without --no-uninstall the tool removes the App afterwards, and with it the
// sign-in the next run needs.
//
// Every step prints a "SMOKE:" line; the test fails on the first step that
// does not reach the expected state.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import 'package:redroid_mobile/app.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/features/session/control/tool_panel.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';
import 'package:redroid_mobile/main.dart' as app;

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('connect, hold, continue, switch quality, release', (
    WidgetTester tester,
  ) async {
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
    // first idle one.
    const String wanted = String.fromEnvironment('SMOKE_DEVICE');
    // Any UI language: an idle card is the one with a success-tone pill.
    final Finder target = wanted.isEmpty
        ? find.byWidgetPredicate(
            (Widget widget) =>
                widget is StatusPill && widget.tone == StatusTone.success,
          )
        : find.text(wanted);
    await _until(tester, 'device $wanted', () => target.evaluate().isNotEmpty);
    await tester.tap(target.first);
    _log('tapped ${wanted.isEmpty ? 'the first idle device' : wanted}');
    // 2.0: the card opens the detail page; its primary button connects.
    await _until(
      tester,
      'detail page',
      () => find.byKey(const Key('detail-primary')).evaluate().isNotEmpty,
    );
    await tester.tap(find.byKey(const Key('detail-primary')));

    final Stopwatch clock = Stopwatch()..start();
    await _until(
      tester,
      'first picture',
      () => _phase(tester) == SessionPhase.streaming,
    );
    _log(
      'streaming after ${clock.elapsedMilliseconds} ms '
      '(first frame ${_view(tester).firstFrameDelay?.inMilliseconds} ms)',
    );

    await _wait(tester, const Duration(seconds: 1));
    if (find.byKey(const Key('coach-skip')).evaluate().isNotEmpty) {
      await tester.tap(find.byKey(const Key('coach-skip')));
      _log('skipped the first-run guide');
    }
    await _wait(tester, const Duration(seconds: 9));
    expect(
      _phase(tester),
      SessionPhase.streaming,
      reason: 'stream dropped within 10 s',
    );
    _log('still streaming after 10 s');

    await _revealNav(tester);
    await tester.tap(find.byKey(const Key('nav-home')));
    await _wait(tester, const Duration(seconds: 1));
    _log('sent HOME');

    await _openMore(tester);
    await _tapInMore(tester, const Key('more-disconnect'));
    await _until(tester, 'held', () => _phase(tester) == SessionPhase.held);
    _log('disconnected, control kept');

    await tester.tap(find.byKey(const Key('held-continue')));
    clock.reset();
    await _until(
      tester,
      'resumed picture',
      () => _phase(tester) == SessionPhase.streaming,
    );
    _log('continued in ${clock.elapsedMilliseconds} ms');

    await _openMore(tester);
    await tester.tap(find.byKey(const Key('quality-high')));
    clock.reset();
    await _until(
      tester,
      'high quality picture',
      () =>
          _phase(tester) == SessionPhase.streaming &&
          _view(tester).profile == StreamProfile.high,
    );
    _log(
      'switched to high in ${clock.elapsedMilliseconds} ms, '
      'video ${_view(tester).videoWidth}x${_view(tester).videoHeight}',
    );
    await _wait(tester, const Duration(seconds: 5));
    expect(_phase(tester), SessionPhase.streaming);

    await _openMore(tester);
    await _tapInMore(tester, const Key('more-release'));
    await _until(
      tester,
      'release dialog',
      () => find.byKey(const Key('release-confirm')).evaluate().isNotEmpty,
    );
    await tester.tap(find.byKey(const Key('release-confirm')));
    await _until(
      tester,
      'back on the list',
      () => find.byKey(const Key('devices-view-toggle')).evaluate().isNotEmpty,
    );
    expect(_view(tester).snapshot.endReason, 'released');
    _log('released and back on the device list');
  });
}

SessionView _view(WidgetTester tester) {
  final ProviderContainer container = ProviderScope.containerOf(
    tester.element(find.byType(RedroidApp)),
  );
  return container.read(sessionControllerProvider);
}

SessionPhase _phase(WidgetTester tester) => _view(tester).snapshot.phase;

/// The navigation preference is per phone: with the floating ball or the
/// immersive handle, the bar (and its keys) appears only after a tap.
Future<void> _revealNav(WidgetTester tester) async {
  if (find.byKey(const Key('nav-home')).evaluate().isNotEmpty) return;
  if (find.byKey(const Key('nav-ball')).evaluate().isNotEmpty) {
    await tester.tap(find.byKey(const Key('nav-ball')));
    _log('opened the navigation from the floating ball');
  } else if (find.byKey(const Key('nav-handle')).evaluate().isNotEmpty) {
    await tester.drag(
      find.byKey(const Key('nav-handle')),
      const Offset(0, -40),
    );
    _log('opened the navigation by swiping up the immersive handle');
  }
  await _until(
    tester,
    'navigation bar',
    () => find.byKey(const Key('nav-home')).evaluate().isNotEmpty,
  );
}

Future<void> _openMore(WidgetTester tester) async {
  await _revealNav(tester);
  await tester.tap(find.byKey(const Key('nav-more')));
  await _until(
    tester,
    'more sheet',
    () => find.byKey(const Key('more-sound')).evaluate().isNotEmpty,
  );
}

/// The sheet is a lazy list: rows below the fold are not built until they
/// scroll in, so they cannot be found (or tapped) before that.
Future<void> _tapInMore(WidgetTester tester, Key key) async {
  await tester.scrollUntilVisible(
    find.byKey(key),
    120,
    scrollable: find
        .descendant(
          of: find.byType(ToolPanel),
          matching: find.byType(Scrollable),
        )
        .first,
  );
  await tester.pump();
  await tester.tap(find.byKey(key));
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
      final SessionView? view = _viewOrNull(tester);
      fail(
        'timed out waiting for $what; phase=${view?.snapshot.phase} '
        'end=${view?.snapshot.endReason} failure=${view?.failureMessage}',
      );
    }
    await _wait(tester, const Duration(milliseconds: 200));
  }
}

SessionView? _viewOrNull(WidgetTester tester) {
  if (find.byType(RedroidApp).evaluate().isEmpty) return null;
  return _view(tester);
}

Future<void> _wait(WidgetTester tester, Duration duration) async {
  await Future<void>.delayed(duration);
  await tester.pump();
}

void _log(String line) {
  debugPrint('SMOKE: $line');
}
