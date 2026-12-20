import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/me/about_page.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';
import 'package:redroid_mobile/features/me/update/force_update_page.dart';
import 'package:redroid_mobile/features/me/update/update_controller.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class _Config extends MobileConfigController {
  _Config(this.config);

  final MobileConfig config;

  @override
  Future<MobileConfig> build() async => config;
}

MobileConfig _config({int minAppBuild = 0}) {
  return MobileConfig.fromJson(<String, Object?>{
    'data': <String, Object?>{
      'apiVersion': 2,
      'platformVersion': '0.7.0',
      'minAppBuild': minAppBuild,
      'branding': <String, Object?>{'productName': 'Acme Cloud'},
      'policy': <String, Object?>{},
      'license': <String, Object?>{
        'state': 'valid',
        'edition': 'professional',
        'features': <String>['mobile'],
      },
      'releases': <String, Object?>{
        'android': <String, Object?>{
          'version': '2.0.4',
          'buildNumber': 204,
          'fileName': 'redroid-cloud-2.0.4-204.apk',
          'sha256': '0' * 64,
          'sizeBytes': 1,
          'notes': '任务页',
          'publishedAt': '2026-09-28T00:00:00.000Z',
          'url': '/downloads/mobile/redroid-cloud-2.0.4-204.apk',
        },
      },
      'pairing': <String, Object?>{'enabled': true},
    },
  });
}

Widget _app(Widget home, MobileConfig config) {
  return ProviderScope(
    overrides: [
      mobileConfigProvider.overrideWith(() => _Config(config)),
      localBuildProvider.overrideWithValue(203),
    ],
    child: MaterialApp(
      locale: const Locale('zh'),
      theme: rcTheme(Brightness.light),
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const <LocalizationsDelegate<Object>>[
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      home: home,
    ),
  );
}

void main() {
  testWidgets('About shows the platform, the license and the new version', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(_app(const AboutPage(), _config()));
    await tester.pumpAndSettle();
    expect(find.text('Acme Cloud'), findsOneWidget);
    expect(find.text('0.7.0'), findsOneWidget);
    expect(find.text('专业版 · 有效'), findsOneWidget);
    expect(find.text('新版本 2.0.4'), findsOneWidget);
  });

  testWidgets('an update the user asked for can be put off', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _app(const ForceUpdatePage(optional: true), _config()),
    );
    await tester.pumpAndSettle();
    expect(find.text('发现新版本 2.0.4'), findsOneWidget);
    expect(find.byKey(const Key('update-later')), findsOneWidget);
    expect(find.text('需要更新到 2.0.4 才能继续使用'), findsNothing);
  });

  testWidgets('a required update cannot be put off, even if asked optional', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _app(const ForceUpdatePage(optional: true), _config(minAppBuild: 204)),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('update-later')), findsNothing);
    expect(find.byKey(const Key('update-back')), findsNothing);
  });
}
