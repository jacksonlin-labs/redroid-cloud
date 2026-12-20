import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'package:redroid_mobile/core/diagnostics/log_ring.dart';
import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/features/auth/device_identity.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/me/diagnostics_client.dart';
import 'package:redroid_mobile/features/me/diagnostics_page.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/features/stream/debug_stats.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

void main() {
  testWidgets('the upload carries the real version, model and debug panel', (
    WidgetTester tester,
  ) async {
    PackageInfo.setMockInitialValues(
      appName: 'Redroid Cloud',
      packageName: 'cloud.redroid.mobile',
      version: '2.0.6',
      buildNumber: '208',
      buildSignature: '',
    );
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      deviceChannel,
      (MethodCall call) async =>
          call.method == 'deviceModel' ? 'iPhone14,5' : 'Smith’s iPhone',
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        deviceChannel,
        null,
      ),
    );
    final _Recorder recorder = _Recorder();
    final DebugStats debug = DebugStats()
      ..addRtt(12)
      ..addRtt(30);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          secureStoreProvider.overrideWithValue(_MemoryStore()),
          diagnosticsClientProvider.overrideWithValue(recorder),
          sessionControllerProvider.overrideWith(
            () => _Session(
              SessionView(
                snapshot: const SessionSnapshot(phase: SessionPhase.held),
                debug: debug,
              ),
            ),
          ),
        ],
        child: MaterialApp(
          theme: rcTheme(Brightness.light),
          locale: const Locale('zh'),
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: const <LocalizationsDelegate<Object>>[
            AppLocalizations.delegate,
            GlobalMaterialLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
            GlobalCupertinoLocalizations.delegate,
          ],
          home: const DiagnosticsPage(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byType(RcPrimaryButton));
    await tester.pumpAndSettle();

    expect(recorder.appVersion, '2.0.6+208');
    expect(recorder.device?['appVersion'], '2.0.6+208');
    // The hardware model, never the user-chosen device name.
    expect(recorder.device?['model'], 'iPhone14,5');
    expect(recorder.lastSession?['phase'], 'held');
    expect(recorder.lastSession?['rttP95'], 30);
    // Let the success toast's dismiss timer run out.
    await tester.pump(const Duration(seconds: 10));
  });
}

class _Recorder implements DiagnosticsClient {
  String? appVersion;
  Map<String, Object?>? device;
  Map<String, Object?>? lastSession;

  @override
  Never get client => throw UnimplementedError();

  @override
  Future<DiagnosticsUpload> upload({
    required LogRing ring,
    required Map<String, Object?> device,
    required Map<String, Object?> lastSession,
    required String note,
    required String platform,
    required String appVersion,
    Map<String, String> extraLogs = const <String, String>{},
  }) async {
    this.appVersion = appVersion;
    this.device = device;
    this.lastSession = lastSession;
    return const DiagnosticsUpload(id: 'd', sizeBytes: 1);
  }
}

class _Session extends SessionController {
  _Session(this.view);

  final SessionView view;

  @override
  SessionView build() => view;
}

class _MemoryStore implements SecureStore {
  @override
  Future<void> delete(String key) async {}

  @override
  Future<String?> read(String key) async => null;

  @override
  Future<void> write(String key, String value) async {}
}
