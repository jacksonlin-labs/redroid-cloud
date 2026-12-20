import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/session/control_page.dart';
import 'package:redroid_mobile/features/stream/nav/nav_chrome.dart';
import 'package:redroid_mobile/features/stream/nav/nav_mode.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  test('a short side of 600 does not lock orientation', () {
    expect(locksOrientation(599), isTrue);
    expect(locksOrientation(600), isFalse);
  });

  testWidgets('a large screen does not ask the system to rotate', (
    WidgetTester tester,
  ) async {
    final List<String> methods = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (MethodCall call) async {
        methods.add(call.method);
        return null;
      },
    );
    addTearDown(() {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      );
    });
    await tester.pumpWidget(
      MediaQuery(
        data: const MediaQueryData(size: Size(900, 700)),
        child: Builder(
          builder: (BuildContext context) {
            if (locksOrientation(MediaQuery.sizeOf(context).shortestSide)) {
              SystemOrientationLock().apply(1920, 1080);
            }
            return const SizedBox.expand();
          },
        ),
      ),
    );
    await tester.pump();
    expect(
      methods.where((String method) => method.contains('Orientation')),
      isEmpty,
    );
  });

  testWidgets('the four navigation modes keep their chrome', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(_chrome(NavMode.bar, landscape: false));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('stream-nav-bar')), findsOneWidget);
    expect(find.byKey(const Key('nav-ball')), findsNothing);

    await tester.pumpWidget(_chrome(NavMode.side, landscape: false));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('stream-nav-bar')), findsOneWidget);

    await tester.pumpWidget(_chrome(NavMode.ball, landscape: false));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('nav-ball')), findsOneWidget);
    expect(find.byKey(const Key('stream-nav-bar')), findsNothing);

    await tester.pumpWidget(_chrome(NavMode.immersive, landscape: false));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('nav-handle')), findsOneWidget);
    expect(find.byKey(const Key('stream-nav-bar')), findsNothing);
    expect(find.byType(GestureDetector), findsNothing);
  });

  testWidgets('swiping up on the immersive handle shows the bar', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(_chrome(NavMode.immersive, landscape: false));
    await tester.pumpAndSettle();
    // A tap is not a swipe.
    await tester.tap(find.byKey(const Key('nav-handle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('stream-nav-bar')), findsNothing);

    await tester.drag(
      find.byKey(const Key('nav-handle')),
      const Offset(0, -40),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('stream-nav-bar')), findsOneWidget);
  });

  testWidgets('dragging the ball moves it without opening the bar', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(_chrome(NavMode.ball, landscape: false));
    await tester.pumpAndSettle();
    await tester.drag(find.byKey(const Key('nav-ball')), const Offset(0, 120));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('stream-nav-bar')), findsNothing);

    await tester.tap(find.byKey(const Key('nav-ball')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('stream-nav-bar')), findsOneWidget);
  });
}

Widget _chrome(NavMode mode, {required bool landscape}) {
  return MaterialApp(
    locale: const Locale('zh'),
    supportedLocales: AppLocalizations.supportedLocales,
    localizationsDelegates: const <LocalizationsDelegate<Object>>[
      AppLocalizations.delegate,
      GlobalMaterialLocalizations.delegate,
      GlobalWidgetsLocalizations.delegate,
      GlobalCupertinoLocalizations.delegate,
    ],
    home: Scaffold(
      body: Stack(
        children: <Widget>[NavChrome(mode: mode, landscape: landscape)],
      ),
    ),
  );
}
