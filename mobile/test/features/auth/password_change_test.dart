import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/auth/login_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  testWidgets('the new-password form rejects a short or mismatched password', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [authControllerProvider.overrideWith(_PasswordChange.new)],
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
          home: const LoginPage(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    FilledButton submit() {
      return tester.widget<FilledButton>(
        find.descendant(
          of: find.byKey(const ValueKey<String>('login-submit')),
          matching: find.byType(FilledButton),
        ),
      );
    }

    expect(submit().onPressed, isNull);
    await tester.enterText(
      find.byKey(const ValueKey<String>('login-new-password')),
      'short',
    );
    await tester.pump();
    expect(find.text('新密码至少 8 位'), findsOneWidget);
    expect(submit().onPressed, isNull);

    await tester.enterText(
      find.byKey(const ValueKey<String>('login-new-password')),
      'longpass1',
    );
    await tester.enterText(
      find.byKey(const ValueKey<String>('login-confirm-password')),
      'otherpass',
    );
    await tester.pump();
    expect(find.text('两次输入的密码不一致'), findsOneWidget);
    expect(submit().onPressed, isNull);

    await tester.enterText(
      find.byKey(const ValueKey<String>('login-confirm-password')),
      'longpass1',
    );
    await tester.pump();
    expect(submit().onPressed, isNotNull);
  });
}

class _PasswordChange extends AuthController {
  @override
  Future<AuthSnapshot> build() async {
    return const AuthSnapshot(
      baseUrl: 'https://192.168.10.144',
      passwordChangeRequired: true,
    );
  }
}
