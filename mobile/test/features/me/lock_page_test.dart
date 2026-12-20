import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/security/app_lock.dart';
import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/me/lock_page.dart';
import 'package:redroid_mobile/features/me/settings_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class _Auth implements BiometricAuth {
  _Auth(this.outcomes);

  final List<BiometricOutcome> outcomes;
  int calls = 0;

  @override
  Future<BiometricOutcome> authenticate(String reason) async {
    final BiometricOutcome next =
        outcomes[calls < outcomes.length ? calls : outcomes.length - 1];
    calls += 1;
    return next;
  }
}

class _Store implements SecureStore {
  final Map<String, String> values = <String, String>{};

  @override
  Future<void> delete(String key) async => values.remove(key);

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async => values[key] = value;
}

Widget _app(Widget home, List<Object> overrides) {
  return ProviderScope(
    overrides: overrides.cast(),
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
  testWidgets('a phone that cannot show the prompt says so and can sign out', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _app(const LockPage(), <Object>[
        biometricAuthProvider.overrideWithValue(
          _Auth(<BiometricOutcome>[BiometricOutcome.unavailable]),
        ),
      ]),
    );
    await tester.pumpAndSettle();
    expect(find.text('无法调起系统验证，可以先退出登录'), findsOneWidget);
    expect(find.byKey(const Key('lock-sign-out')), findsOneWidget);
    expect(find.byKey(const Key('lock-unlock')), findsOneWidget);
  });

  testWidgets('a cancel is not a failure; five failures leave only sign out', (
    WidgetTester tester,
  ) async {
    final _Auth auth = _Auth(<BiometricOutcome>[
      BiometricOutcome.canceled,
      BiometricOutcome.failed,
    ]);
    await tester.pumpWidget(
      _app(const LockPage(), <Object>[
        biometricAuthProvider.overrideWithValue(auth),
      ]),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('lock-problem')), findsNothing);
    for (int i = 0; i < 5; i += 1) {
      await tester.tap(find.byKey(const Key('lock-unlock')));
      await tester.pumpAndSettle();
    }
    expect(find.byKey(const Key('lock-unlock')), findsNothing);
    expect(find.byKey(const Key('lock-sign-out')), findsOneWidget);
    expect(auth.calls, 6);
  });

  testWidgets('a passed check unlocks', (WidgetTester tester) async {
    late ProviderContainer container;
    await tester.pumpWidget(
      _app(
        Consumer(
          builder: (BuildContext context, WidgetRef ref, Widget? child) {
            container = ProviderScope.containerOf(context);
            return const LockPage();
          },
        ),
        <Object>[
          biometricAuthProvider.overrideWithValue(
            _Auth(<BiometricOutcome>[BiometricOutcome.passed]),
          ),
        ],
      ),
    );
    container.read(appLockProvider.notifier).lock();
    // The router leaves the page on unlock; here the spinner keeps going.
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(container.read(appLockProvider), isFalse);
  });

  testWidgets('the app lock switch stays off when the check does not pass', (
    WidgetTester tester,
  ) async {
    final _Store store = _Store();
    await tester.pumpWidget(
      _app(const SettingsPage(), <Object>[
        secureStoreProvider.overrideWithValue(store),
        biometricAuthProvider.overrideWithValue(
          _Auth(<BiometricOutcome>[BiometricOutcome.notSetUp]),
        ),
      ]),
    );
    await tester.pumpAndSettle();
    Switch tile() => tester.widget<Switch>(
      find.descendant(
        of: find.byKey(const Key('pref-app-lock')),
        matching: find.byType(Switch),
      ),
    );
    await tester.tap(
      find.descendant(
        of: find.byKey(const Key('pref-app-lock')),
        matching: find.byType(Switch),
      ),
    );
    await tester.pump();
    expect(tile().value, isFalse);
    expect(store.values.values, isNot(contains('1')));
    expect(find.text('这台手机没有设置锁屏密码或指纹，无法使用应用锁'), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
  });
}
