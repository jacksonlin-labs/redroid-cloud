import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:url_launcher/url_launcher.dart';

import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';
import 'package:redroid_mobile/features/me/update/update_controller.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// 02 §5.15 forced update, and the same install flow when the user asks for
/// an update that is not required ([optional]): then it says "new version",
/// has a way back and a "later".
class ForceUpdatePage extends ConsumerStatefulWidget {
  const ForceUpdatePage({this.optional = false, super.key});

  final bool optional;

  @override
  ConsumerState<ForceUpdatePage> createState() => _ForceUpdatePageState();
}

class _ForceUpdatePageState extends ConsumerState<ForceUpdatePage> {
  bool _busy = false;

  Future<void> _android(MobileRelease release) async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      final AuthSnapshot? auth = ref.read(authControllerProvider).asData?.value;
      final Uri url = Uri.parse(auth?.baseUrl ?? '').resolve(release.url);
      final response = await ref
          .read(httpClientProvider)
          .get(
            url,
            headers: <String, String>{
              'Accept': 'application/vnd.android.package-archive',
            },
          );
      final Directory dir = await getTemporaryDirectory();
      final File file = await storeVerifiedApk(
        directory: dir,
        buildNumber: release.buildNumber,
        bytes: response.bodyBytes,
        sha256: release.sha256,
        sizeBytes: release.sizeBytes,
      );
      await ApkInstaller.install(file.path);
    } on UpdateChecksumMismatch {
      if (!mounted) return;
      showRcToast(context, l10n.updateChecksumFailed, success: false);
    } on Object {
      if (!mounted) return;
      showRcToast(context, l10n.devicesRetry, success: false);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool forced = ref.watch(updateRequiredProvider);
    final bool optional = widget.optional && !forced;
    final MobileRelease? release = ref
        .watch(mobileConfigProvider)
        .asData
        ?.value
        .release;
    final String version = release?.version ?? '';
    return PopScope<Object?>(
      canPop: !forced,
      child: Scaffold(
        appBar: optional
            ? AppBar(
                key: const Key('update-back'),
                backgroundColor: Colors.transparent,
                elevation: 0,
              )
            : null,
        body: Padding(
          padding: const EdgeInsets.all(RcSpace.x6),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: <Widget>[
              const Icon(Icons.system_update_alt, size: 56),
              const SizedBox(height: RcSpace.x4),
              Text(
                optional
                    ? l10n.updateAvailableTitle(version)
                    : l10n.forceUpdateTitle(version),
                style: RcType.titleM,
                textAlign: TextAlign.center,
              ),
              if (release != null && release.notes.isNotEmpty) ...<Widget>[
                const SizedBox(height: RcSpace.x3),
                Text(release.notes, textAlign: TextAlign.center),
              ],
              const SizedBox(height: RcSpace.x6),
              if (Platform.isIOS)
                RcPrimaryButton(
                  label: l10n.forceUpdateTestFlight,
                  onPressed: () {
                    launchUrl(
                      Uri.parse('itms-beta://'),
                      mode: LaunchMode.externalApplication,
                    );
                  },
                )
              else
                RcPrimaryButton(
                  label: l10n.forceUpdateAction,
                  loading: _busy,
                  onPressed: release == null || _busy
                      ? null
                      : () => _android(release),
                ),
              if (optional)
                TextButton(
                  key: const Key('update-later'),
                  onPressed: () => Navigator.of(context).maybePop(),
                  child: Text(l10n.updateLater),
                ),
              if (forced)
                TextButton(
                  onPressed: () {
                    ref.read(authControllerProvider.notifier).logout();
                  },
                  child: Text(l10n.devicesLogout),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
