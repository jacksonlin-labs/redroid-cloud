import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';

import 'package:redroid_mobile/features/session/debug_panel.dart';
import 'package:redroid_mobile/features/session/control/tool_panel.dart';
import 'package:redroid_mobile/features/session/revoked_dialog.dart';
import 'package:redroid_mobile/features/session/status_bar.dart';
import 'package:redroid_mobile/features/stream/debug_stats.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  testWidgets(
    'the more sheet switches quality, sound, keys, paste, and debug',
    (WidgetTester tester) async {
      StreamProfile? profile;
      bool? sound;
      final List<int> keys = <int>[];
      var pasted = false;
      var debug = false;
      var disconnected = false;

      await tester.pumpWidget(
        _wrap(
          ToolPanel(
            profile: StreamProfile.standard,
            soundOn: true,
            debugOn: false,
            onProfile: (StreamProfile next) => profile = next,
            onSound: (bool on) => sound = on,
            onVolumeUp: () => keys.add(keycodeVolumeUp),
            onVolumeDown: () => keys.add(keycodeVolumeDown),
            onPower: () => keys.add(keycodePower),
            onPaste: () => pasted = true,
            onDebug: (bool on) => debug = on,
            onDisconnect: () => disconnected = true,
            onRelease: () {},
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('高清'));
      await tester.tap(find.text('流畅'));
      await tester.tap(find.byKey(const Key('more-sound')));
      await tester.tap(find.byKey(const Key('tool-power')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('more-volume-up')));
      await tester.tap(find.byKey(const Key('more-volume-down')));
      await tester.tap(find.byKey(const Key('more-power')));
      await tester.tap(find.byKey(const Key('more-paste')));
      await tester.tap(find.byKey(const Key('more-debug')));
      await tester.ensureVisible(find.byKey(const Key('more-disconnect')));
      await tester.tap(find.byKey(const Key('more-disconnect')));
      await tester.pump();

      expect(profile, StreamProfile.smooth);
      expect(sound, isFalse);
      expect(keys, <int>[24, 25, 26]);
      expect(pasted, isTrue);
      expect(debug, isTrue);
      expect(disconnected, isTrue);
    },
  );

  testWidgets('release asks before it runs', (WidgetTester tester) async {
    var released = 0;
    await tester.pumpWidget(
      _wrap(
        ToolPanel(
          profile: StreamProfile.standard,
          soundOn: true,
          debugOn: false,
          onProfile: (StreamProfile next) {},
          onSound: (bool on) {},
          onVolumeUp: () {},
          onVolumeDown: () {},
          onPower: () {},
          onPaste: () {},
          onDebug: (bool on) {},
          onDisconnect: () {},
          onRelease: () => released += 1,
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.byKey(const Key('more-release')));
    await tester.tap(find.byKey(const Key('more-release')));
    await tester.pumpAndSettle();
    expect(released, 0);
    expect(find.text('释放后这台云手机可以给其他人使用'), findsOneWidget);

    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(released, 0);

    await tester.tap(find.byKey(const Key('more-release')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('释放').last);
    await tester.pumpAndSettle();
    expect(released, 1);
  });

  testWidgets('the debug panel shows resolution and bitrate and copies them', (
    WidgetTester tester,
  ) async {
    String? copied;
    final DebugStats stats = DebugStats(
      rttP50: 12,
      rttP95: 20,
      width: 1080,
      height: 2400,
      fps: 30,
      kbps: 3712,
      targetKbps: 4000,
      packetsLost: 0,
      jitterMs: 4,
      decoder: 'OMX',
      epoch: 1,
      streamId: 'stream-1',
    );

    await tester.pumpWidget(
      _wrap(DebugPanel(stats: stats, onCopy: (String text) => copied = text)),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('1080×2400'), findsOneWidget);
    expect(find.textContaining('3712kbps（目标 4000kbps）'), findsOneWidget);
    expect(find.textContaining('stream-1'), findsOneWidget);

    await tester.tap(find.byKey(const Key('debug-copy')));
    await tester.pump();
    expect(copied, contains('1080×2400'));
    expect(copied, contains('3712kbps（目标 4000kbps）'));
  });

  testWidgets('a revoked session is a dialog with only back to the list', (
    WidgetTester tester,
  ) async {
    var backs = 0;
    await tester.pumpWidget(
      _wrap(RevokedDialog(reason: '控制已被管理员收回', onBack: () => backs += 1)),
    );
    await tester.pumpAndSettle();

    expect(find.text('控制已被收回：控制已被管理员收回'), findsOneWidget);
    expect(find.text('返回列表'), findsOneWidget);
    expect(find.byType(TextButton), findsOneWidget);

    await tester.tap(find.text('返回列表'));
    expect(backs, 1);
  });

  testWidgets('the status bar shows the delay tier and hides after 3 seconds', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _wrap(
        const StreamStatusBar(
          deviceName: '前台机',
          delayMs: 24,
          profile: StreamProfile.standard,
          soundOn: true,
        ),
      ),
    );
    await tester.pump();
    // Shown for 3 s on entry, then hidden until the top zone is tapped.
    expect(find.textContaining('前台机'), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('status-hot-zone')));
    await tester.pump();
    expect(find.textContaining('前台机'), findsOneWidget);
    expect(find.textContaining('24ms'), findsOneWidget);
    expect(find.text('标清'), findsOneWidget);
    expect(
      tester.widget<Text>(find.byKey(const Key('status-delay'))).style?.color,
      const Color(0xFF16A34A),
    );

    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    expect(
      tester
          .widget<IgnorePointer>(
            find
                .ancestor(
                  of: find.byKey(const Key('status-bar')),
                  matching: find.byType(IgnorePointer),
                )
                .first,
          )
          .ignoring,
      isTrue,
    );
  });
}

Widget _wrap(Widget child) {
  return MaterialApp(
    locale: const Locale('zh'),
    theme: rcTheme(Brightness.light),
    supportedLocales: AppLocalizations.supportedLocales,
    localizationsDelegates: const <LocalizationsDelegate<Object>>[
      AppLocalizations.delegate,
      GlobalMaterialLocalizations.delegate,
      GlobalWidgetsLocalizations.delegate,
      GlobalCupertinoLocalizations.delegate,
    ],
    home: Scaffold(body: child),
  );
}
