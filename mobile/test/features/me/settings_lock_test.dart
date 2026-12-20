import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/security/app_lock.dart';
import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/me/settings_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  testWidgets('a required biometric policy disables the app lock switch', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          secureStoreProvider.overrideWithValue(_Store()),
          mobilePolicyProvider.overrideWithValue(
            const MobilePolicy(requireBiometric: true),
          ),
        ],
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
          home: const SettingsPage(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final Switch tile = tester.widget<Switch>(
      find.descendant(
        of: find.byKey(const Key('pref-app-lock')),
        matching: find.byType(Switch),
      ),
    );
    expect(tile.onChanged, isNull);
    expect(tile.value, isTrue);
  });
}

class _Store implements SecureStore {
  @override
  Future<void> delete(String key) async {}

  @override
  Future<String?> read(String key) async => null;

  @override
  Future<void> write(String key, String value) async {}
}
