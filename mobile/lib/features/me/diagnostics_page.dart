import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import 'package:redroid_mobile/core/diagnostics/diagnostics_bundle.dart';
import 'package:redroid_mobile/core/diagnostics/rc_log.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/server/profile_repository.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/auth/device_identity.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/me/diagnostics_client.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class DiagnosticsPage extends ConsumerStatefulWidget {
  const DiagnosticsPage({super.key});

  @override
  ConsumerState<DiagnosticsPage> createState() => _DiagnosticsPageState();
}

class _DiagnosticsPageState extends ConsumerState<DiagnosticsPage> {
  final TextEditingController _note = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  Future<String> _version() async {
    try {
      final PackageInfo info = await PackageInfo.fromPlatform();
      return '${info.version}+${info.buildNumber}';
    } on Object catch (error) {
      RcLog.write('diagnostics.version failed ${error.runtimeType}');
      return 'unknown';
    }
  }

  Future<Map<String, Object?>> _device() async {
    final AuthSnapshot? auth = ref.read(authControllerProvider).asData?.value;
    final String version = await _version();
    final String? profileId = ref.read(activeProfileIdProvider);
    String origin = auth?.baseUrl ?? '';
    if (profileId != null) {
      final profile = await ProfileRepository(ref.read(secureStoreProvider))
          .active();
      if (profile != null) origin = profile.origin.toString();
    }
    return <String, Object?>{
      'model': await deviceModel(),
      'os': Platform.operatingSystemVersion,
      'appVersion': version,
      'origin': origin,
    };
  }

  /// The debug panel of the current or last session on this device.
  Map<String, Object?> _lastSession() {
    final SessionView view = ref.read(sessionControllerProvider);
    return <String, Object?>{
      'phase': view.snapshot.phase.name,
      ...view.debug.toSnapshot(),
    };
  }

  Future<void> _upload() async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      await ref
          .read(diagnosticsClientProvider)
          .upload(
            ring: RcLog.ring,
            device: await _device(),
            lastSession: _lastSession(),
            note: _note.text,
            platform: diagnosticsPlatform(),
            appVersion: await _version(),
          );
      if (!mounted) return;
      showRcToast(context, l10n.meDiagnosticsSent, success: true);
    } on StateError {
      if (!mounted) return;
      showRcToast(context, l10n.meDiagnosticsTooBig, success: false);
    } on Object {
      if (!mounted) return;
      showRcToast(context, l10n.devicesRetry, success: false);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _share() async {
    final Uint8List zip = buildDiagnosticsZip(
      ring: RcLog.ring,
      device: await _device(),
      lastSession: _lastSession(),
    );
    final Directory dir = await getTemporaryDirectory();
    final File file = File('${dir.path}/diagnostics.zip');
    await file.writeAsBytes(zip, flush: true);
    await SharePlus.instance.share(
      ShareParams(files: <XFile>[XFile(file.path)]),
    );
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.meDiagnostics)),
      body: ListView(
        padding: const EdgeInsets.all(RcSpace.x4),
        children: <Widget>[
          TextField(
            controller: _note,
            maxLength: 500,
            decoration: InputDecoration(labelText: l10n.meDiagnosticsNote),
          ),
          const SizedBox(height: RcSpace.x4),
          RcPrimaryButton(
            label: l10n.meDiagnosticsSend,
            onPressed: _busy ? null : _upload,
          ),
          const SizedBox(height: RcSpace.x3),
          TextButton(
            onPressed: _busy ? null : _share,
            child: Text(l10n.meDiagnosticsShare),
          ),
        ],
      ),
    );
  }
}
