import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/session/control/control_coach.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  testWidgets('the guide shows one hint at a time and finishes on the third', (
    WidgetTester tester,
  ) async {
    var finished = 0;
    await tester.pumpWidget(_wrap(ControlCoach(onFinished: () => finished++)));
    await tester.pumpAndSettle();

    expect(find.text('底栏是云手机的导航键'), findsOneWidget);
    expect(find.text('更多工具在这里'), findsNothing);
    expect(find.text('点屏幕顶部显示状态'), findsNothing);
    expect(find.text('1/3'), findsOneWidget);

    await tester.tap(find.byKey(const Key('coach-next')));
    await tester.pumpAndSettle();
    expect(find.text('底栏是云手机的导航键'), findsNothing);
    expect(find.text('更多工具在这里'), findsOneWidget);

    await tester.tap(find.byKey(const Key('coach-next')));
    await tester.pumpAndSettle();
    expect(find.text('点屏幕顶部显示状态'), findsOneWidget);
    expect(find.byKey(const Key('coach-skip')), findsNothing);
    expect(finished, 0);

    await tester.tap(find.text('知道了'));
    expect(finished, 1);
  });

  testWidgets('skip ends the guide at once', (WidgetTester tester) async {
    var finished = 0;
    await tester.pumpWidget(_wrap(ControlCoach(onFinished: () => finished++)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('coach-skip')));
    expect(finished, 1);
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
