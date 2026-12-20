import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/tools/app_manager/app_manager.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

const InstalledApp _notes = InstalledApp(
  packageName: 'com.example.notes',
  name: 'Notes',
  system: false,
);

void main() {
  test('the app list keeps only valid packages', () {
    final List<InstalledApp> apps = parseInstalledApps(<String, Object?>{
      'applications': <Object?>[
        <String, Object?>{
          'packageName': 'com.example.notes',
          'name': 'Notes',
          'system': false,
        },
        <String, Object?>{'packageName': 'not a package', 'name': 'Bad'},
      ],
    });
    expect(apps, hasLength(1));
    expect(apps.single.packageName, 'com.example.notes');
  });

  test('an unlabelled app shows its last package segment', () {
    expect(appLabel(_notes), 'Notes');
    expect(
      appLabel(
        const InstalledApp(
          packageName: 'xyz.chatboxapp.chatbox',
          name: 'xyz.chatboxapp.chatbox',
          system: false,
        ),
      ),
      'chatbox',
    );
  });

  testWidgets('clear data confirms, then reports success', (
    WidgetTester tester,
  ) async {
    final List<String> calls = <String>[];
    await tester.pumpWidget(
      _app(
        AppManagerSheet(
          apps: const <InstalledApp>[_notes],
          onLaunch: (InstalledApp app) async => true,
          onStop: (InstalledApp app) async => true,
          onUninstall: (InstalledApp app) async => true,
          onClear: (InstalledApp app) async {
            calls.add('clear ${app.packageName}');
            return true;
          },
        ),
      ),
    );
    await tester.tap(find.byKey(const Key('app-more-com.example.notes')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('app-clear-com.example.notes')));
    await tester.pumpAndSettle();
    expect(find.text('清除 Notes 的数据？'), findsOneWidget);
    expect(calls, isEmpty);
    await tester.tap(find.widgetWithText(TextButton, '清除数据'));
    await tester.pump();
    expect(calls, <String>['clear com.example.notes']);
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.text('已清除 Notes 的数据'), findsOneWidget);
    // The app keeps its row: clearing data does not remove it.
    expect(find.byKey(const Key('app-com.example.notes')), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
  });

  testWidgets('cancelling a confirm runs nothing', (WidgetTester tester) async {
    bool ran = false;
    await tester.pumpWidget(
      _app(
        AppManagerSheet(
          apps: const <InstalledApp>[_notes],
          onLaunch: (InstalledApp app) async => true,
          onStop: (InstalledApp app) async => true,
          onUninstall: (InstalledApp app) async => ran = true,
          onClear: (InstalledApp app) async => ran = true,
        ),
      ),
    );
    await tester.tap(find.byKey(const Key('app-more-com.example.notes')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('app-uninstall-com.example.notes')));
    await tester.pumpAndSettle();
    expect(find.text('卸载 Notes？'), findsOneWidget);
    await tester.tap(find.widgetWithText(TextButton, '取消'));
    await tester.pumpAndSettle();
    expect(ran, isFalse);
  });

  testWidgets('an uninstalled app leaves the list; a failure keeps it', (
    WidgetTester tester,
  ) async {
    bool succeed = false;
    await tester.pumpWidget(
      _app(
        AppManagerSheet(
          apps: const <InstalledApp>[_notes],
          onLaunch: (InstalledApp app) async => true,
          onStop: (InstalledApp app) async => true,
          onUninstall: (InstalledApp app) async => succeed,
        ),
      ),
    );
    Future<void> uninstall() async {
      await tester.tap(find.byKey(const Key('app-more-com.example.notes')));
      await tester.pumpAndSettle();
      await tester.tap(
        find.byKey(const Key('app-uninstall-com.example.notes')),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(TextButton, '卸载'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
    }

    await uninstall();
    expect(find.byKey(const Key('app-com.example.notes')), findsOneWidget);
    expect(find.text('已卸载 Notes'), findsNothing);

    succeed = true;
    await uninstall();
    expect(find.byKey(const Key('app-com.example.notes')), findsNothing);
    expect(find.text('已卸载 Notes'), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
  });

  testWidgets('clear data stays out of the menu without the capability', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _app(
        AppManagerSheet(
          apps: const <InstalledApp>[_notes],
          onLaunch: (InstalledApp app) async => true,
          onStop: (InstalledApp app) async => true,
          onUninstall: (InstalledApp app) async => true,
        ),
      ),
    );
    await tester.tap(find.byKey(const Key('app-more-com.example.notes')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('app-stop-com.example.notes')), findsOneWidget);
    expect(find.byKey(const Key('app-clear-com.example.notes')), findsNothing);
  });

  testWidgets('a long package stays on one line', (WidgetTester tester) async {
    const String long =
        'com.example.a.very.long.package.name.that.used.to.wrap.twice';
    await tester.pumpWidget(
      _app(
        AppManagerSheet(
          apps: const <InstalledApp>[
            InstalledApp(packageName: long, name: long, system: false),
          ],
          onLaunch: (InstalledApp app) async => true,
          onStop: (InstalledApp app) async => true,
          onUninstall: (InstalledApp app) async => true,
        ),
      ),
    );
    expect(tester.getSize(find.byKey(const Key('app-$long'))).height, 64);
    expect(tester.takeException(), isNull);
  });
}

Widget _app(Widget home) {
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
    home: Scaffold(body: home),
  );
}
