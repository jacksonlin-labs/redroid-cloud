import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:redroid_mobile/app.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';

void main() {
  testWidgets('shows localized title and uses Material 3', (
    WidgetTester tester,
  ) async {
    tester.platformDispatcher.localeTestValue = const Locale('zh');
    tester.platformDispatcher.localesTestValue = const <Locale>[Locale('zh')];
    addTearDown(tester.platformDispatcher.clearLocaleTestValue);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          secureStoreProvider.overrideWithValue(_MemoryStore()),
          httpClientProvider.overrideWithValue(
            MockClient((http.Request request) async {
              return http.Response('{}', 500);
            }),
          ),
        ],
        child: const RedroidApp(),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('云手机'), findsOneWidget);

    final BuildContext context = tester.element(find.byType(MaterialApp));
    expect(Theme.of(context).useMaterial3, isTrue);
  });
}

class _MemoryStore implements SecureStore {
  @override
  Future<void> delete(String key) async {}

  @override
  Future<String?> read(String key) async => null;

  @override
  Future<void> write(String key, String value) async {}
}
