import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';

import 'package:redroid_mobile/app.dart';
import 'package:redroid_mobile/core/diagnostics/rc_log.dart';
import 'package:redroid_mobile/core/http/platform_http.dart';
import 'package:redroid_mobile/core/http/profile_http_client.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/tls/trust_store.dart';
import 'package:redroid_mobile/features/auth/device_identity.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/me/update/update_controller.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  final DeviceIdentity identity = await resolveDeviceIdentity();
  final SecureStore store = FlutterSecureStore();
  final Uint8List? ca = await loadBundledCa(rootBundle);
  await migrateLegacyInstall(store: store, bundledCaPem: ca);
  final http.Client client = ProfileHttpClient.fromStore(store);
  final Directory logs = await _logDirectory();
  RcLog.files = FileLog(logs);
  installDiagnosticsHooks(logs);
  final bool crash = CrashFile.pending(logs);
  var localBuild = 1;
  try {
    final PackageInfo info = await PackageInfo.fromPlatform();
    localBuild = int.tryParse(info.buildNumber) ?? 1;
  } on Object {
    localBuild = 1;
  }
  runApp(
    ProviderScope(
      overrides: [
        httpClientProvider.overrideWithValue(client),
        deviceIdentityProvider.overrideWithValue(identity),
        crashPendingProvider.overrideWithValue(crash),
        localBuildProvider.overrideWithValue(localBuild),
      ],
      child: const RedroidApp(),
    ),
  );
}

Future<Directory> _logDirectory() async {
  final Directory base = await getApplicationSupportDirectory();
  final Directory logs = Directory('${base.path}/logs');
  if (!logs.existsSync()) logs.createSync(recursive: true);
  return logs;
}
