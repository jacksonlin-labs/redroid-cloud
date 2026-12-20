import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/session/control_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  testWidgets('the control page blocks system back and shows the nav bar', (
    WidgetTester tester,
  ) async {
    tester.view.physicalSize = const Size(400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (MethodCall call) async => null,
    );
    addTearDown(() {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      );
    });

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          httpClientProvider.overrideWithValue(
            MockClient(
              (http.Request request) async => http.Response('{}', 500),
            ),
          ),
          secureStoreProvider.overrideWithValue(_MemoryStore()),
          screenWakeProvider.overrideWithValue(_Wake()),
          orientationLockProvider.overrideWithValue(_Orientation()),
        ],
        child: const MaterialApp(
          locale: Locale('zh'),
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: <LocalizationsDelegate<Object>>[
            AppLocalizations.delegate,
            GlobalMaterialLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
            GlobalCupertinoLocalizations.delegate,
          ],
          home: ControlPage(instanceId: 'inst-1'),
        ),
      ),
    );
    await tester.pump();
    await tester.tap(find.byKey(const Key('coach-skip')));
    await tester.pump();

    final PopScope<Object?> scope = tester.widget<PopScope<Object?>>(
      find.byType(PopScope<Object?>),
    );
    expect(scope.canPop, isFalse);
    expect(find.byKey(const Key('stream-nav-bar')), findsOneWidget);
    expect(find.byType(Listener), findsWidgets);
    expect(find.byType(GestureDetector), findsNothing);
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

class _Wake implements ScreenWake {
  @override
  Future<void> enable() async {}

  @override
  Future<void> disable() async {}
}

class _Orientation implements OrientationLock {
  @override
  Future<void> apply(int width, int height) async {}

  @override
  Future<void> restorePortrait() async {}
}
