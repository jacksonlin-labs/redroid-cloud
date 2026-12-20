import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/session/connect_page.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  testWidgets('shows the three connect steps', (WidgetTester tester) async {
    await tester.pumpWidget(
      _wrap(
        ConnectProgress(
          view: SessionView(
            snapshot: SessionSnapshot(phase: SessionPhase.negotiating),
          ),
          onRetry: () {},
          onBack: () {},
        ),
      ),
    );
    await tester.pump();

    expect(find.text('取得控制'), findsOneWidget);
    expect(find.text('建立连接'), findsOneWidget);
    expect(find.text('等待画面'), findsOneWidget);
    expect(find.byKey(const Key('connect-check')), findsWidgets);
    expect(find.byKey(const Key('connect-spinner')), findsOneWidget);
  });

  testWidgets('an occupied device only offers a return to the list', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _wrap(
        ConnectProgress(
          view: SessionView(
            snapshot: SessionSnapshot(
              phase: SessionPhase.ended,
              occupant: 'alice',
              failureStep: 1,
            ),
            failureMessage: '设备正被 alice 使用',
          ),
          onRetry: () {},
          onBack: () {},
        ),
      ),
    );
    await tester.pump();

    expect(find.text('设备正被 alice 使用'), findsOneWidget);
    expect(find.text('返回列表'), findsOneWidget);
    expect(find.text('重试'), findsNothing);
    expect(find.byKey(const Key('connect-failed')), findsOneWidget);
  });

  testWidgets('a missing thumbnail stays a plain black backdrop', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _wrap(
        ConnectProgress(
          view: SessionView(
            snapshot: SessionSnapshot(phase: SessionPhase.acquiring),
          ),
          deviceName: '前台机',
          onRetry: () {},
          onBack: () {},
        ),
      ),
    );
    await tester.pump();
    expect(find.byKey(const Key('connect-plain')), findsOneWidget);
    expect(find.byKey(const Key('connect-blur')), findsNothing);
    expect(find.text('局域网 · 自动画质'), findsOneWidget);
    expect(find.text('前台机'), findsOneWidget);
  });

  testWidgets('a thumbnail is blurred behind the steps', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _wrap(
        ConnectProgress(
          view: SessionView(
            snapshot: SessionSnapshot(phase: SessionPhase.acquiring),
          ),
          backdrop: const ColoredBox(color: Colors.white),
          onRetry: () {},
          onBack: () {},
        ),
      ),
    );
    await tester.pump();
    expect(find.byKey(const Key('connect-blur')), findsOneWidget);
  });
}

Widget _wrap(Widget child) {
  return MaterialApp(
    locale: const Locale('zh'),
    supportedLocales: AppLocalizations.supportedLocales,
    localizationsDelegates: const <LocalizationsDelegate<Object>>[
      AppLocalizations.delegate,
      GlobalMaterialLocalizations.delegate,
      GlobalWidgetsLocalizations.delegate,
      GlobalCupertinoLocalizations.delegate,
    ],
    home: child,
  );
}
