import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/features/admin/admin_page.dart';
import 'package:redroid_mobile/features/admin/admin_quota.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  test('the admin entry stays hidden without a license or dashboard scope', () {
    expect(const Capabilities().canViewAdmin, isFalse);
    expect(const Capabilities().canForceRelease, isFalse);
  });

  test('usage above 90 percent is a warning', () {
    expect(quotaTone(90, 100), StatusTone.success);
    expect(quotaTone(91, 100), StatusTone.warning);
    expect(quotaTone(0, 0), StatusTone.neutral);
  });

  testWidgets('the quota bar exposes the warning tone', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: rcTheme(Brightness.light),
        home: const Scaffold(
          body: QuotaBar(label: 'instances', used: 91, total: 100),
        ),
      ),
    );
    expect(find.byKey(const Key('quota-warning')), findsOneWidget);
  });

  testWidgets('force release asks before it confirms', (
    WidgetTester tester,
  ) async {
    var released = false;
    await tester.pumpWidget(
      MaterialApp(
        theme: rcTheme(Brightness.light),
        locale: const Locale('zh'),
        supportedLocales: AppLocalizations.supportedLocales,
        localizationsDelegates: const <LocalizationsDelegate<Object>>[
          AppLocalizations.delegate,
          GlobalMaterialLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate,
          GlobalCupertinoLocalizations.delegate,
        ],
        home: Builder(
          builder: (BuildContext context) {
            return TextButton(
              onPressed: () async {
                released = await confirmForceRelease(context);
              },
              child: const Text('open'),
            );
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('force-release-confirm')), findsOneWidget);
    expect(released, isFalse);
    await tester.tap(find.byKey(const Key('force-release-confirm')));
    await tester.pumpAndSettle();
    expect(released, isTrue);
  });
}
