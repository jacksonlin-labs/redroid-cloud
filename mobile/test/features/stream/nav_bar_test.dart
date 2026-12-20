import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/stream/nav_bar.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart' as rc;

void main() {
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (
          MethodCall call,
        ) async {
          return null;
        });
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, null);
  });
  test('nav keys are Android back, home, and recents presses', () {
    final NavKeys keys = NavKeys();

    expect(
      keys.back(),
      const rc.Key(
        seq: 0,
        action: rc.RcKeyAction.press,
        keycode: 4,
        metaState: 0,
      ),
    );
    expect(
      keys.home(),
      const rc.Key(
        seq: 1,
        action: rc.RcKeyAction.press,
        keycode: 3,
        metaState: 0,
      ),
    );
    expect(
      keys.recents(),
      const rc.Key(
        seq: 2,
        action: rc.RcKeyAction.press,
        keycode: 187,
        metaState: 0,
      ),
    );
  });

  testWidgets(
    'portrait bar spans the width, 52 tall, and each button reports a press',
    (WidgetTester tester) async {
      final List<String> pressed = <String>[];
      await _pump(
        tester,
        const Size(400, 800),
        StreamNavBar(
          landscape: false,
          onBack: () => pressed.add('back'),
          onHome: () => pressed.add('home'),
          onRecents: () => pressed.add('recents'),
          onKeyboard: () => pressed.add('keyboard'),
          onMore: () => pressed.add('more'),
        ),
      );

      final Rect bar = tester.getRect(find.byKey(const Key('stream-nav-bar')));
      expect(bar.height, 52);
      expect(bar.left, 16);
      expect(bar.right, 400 - 16);
      expect(bar.bottom, 800 - 8);

      await tester.tap(find.byKey(const Key('nav-back')));
      await tester.tap(find.byKey(const Key('nav-home')));
      await tester.tap(find.byKey(const Key('nav-recents')));
      await tester.tap(find.byKey(const Key('nav-keyboard')));
      await tester.tap(find.byKey(const Key('nav-more')));
      expect(pressed, <String>['back', 'home', 'recents', 'keyboard', 'more']);
    },
  );

  testWidgets('landscape bar stands on the right', (WidgetTester tester) async {
    await _pump(
      tester,
      const Size(800, 400),
      const StreamNavBar(landscape: true),
    );

    final Rect bar = tester.getRect(find.byKey(const Key('stream-nav-bar')));
    expect(bar.width, 52);
    expect(bar.height, greaterThan(bar.width));
    expect(bar.right, 800 - 8);
  });
}

Future<void> _pump(WidgetTester tester, Size size, Widget child) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    MaterialApp(
      locale: const Locale('zh'),
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const <LocalizationsDelegate<Object>>[
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      home: Scaffold(body: Stack(children: <Widget>[child])),
    ),
  );
  await tester.pumpAndSettle();
}
