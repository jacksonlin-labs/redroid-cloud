import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/onboarding/welcome_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  testWidgets('scan and manual add stay disabled until terms are accepted', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      ProviderScope(
        child: MaterialApp(
          locale: const Locale('zh'),
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: const <LocalizationsDelegate<Object>>[
            AppLocalizations.delegate,
            GlobalMaterialLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
            GlobalCupertinoLocalizations.delegate,
          ],
          theme: rcTheme(Brightness.light),
          home: const WelcomePage(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    FilledButton button(String label) {
      return tester.widget<FilledButton>(
        find.widgetWithText(FilledButton, label),
      );
    }

    expect(button('扫码接入').onPressed, isNull);
    expect(button('手动添加服务器').onPressed, isNull);

    await tester.ensureVisible(find.byType(Checkbox));
    await tester.tap(find.byType(Checkbox));
    await tester.pump();

    expect(button('扫码接入').onPressed, isNotNull);
    expect(button('手动添加服务器').onPressed, isNotNull);
  });
}
