import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/features/devices/device_card_model.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

enum DetailKind { connect, resume, releaseAndConnect, busy }

class DetailAction {
  const DetailAction({
    required this.kind,
    required this.label,
    required this.enabled,
  });

  final DetailKind kind;
  final String label;
  final bool enabled;
}

DetailAction detailAction({
  required DeviceAvailability availability,
  required String? occupant,
  required AppLocalizations l10n,
}) {
  return switch (availability) {
    DeviceAvailability.idle => DetailAction(
      kind: DetailKind.connect,
      label: l10n.detailConnect,
      enabled: true,
    ),
    DeviceAvailability.mine => DetailAction(
      kind: DetailKind.resume,
      label: l10n.detailResume,
      enabled: true,
    ),
    DeviceAvailability.mineElsewhere => DetailAction(
      kind: DetailKind.releaseAndConnect,
      label: l10n.deviceReleaseAndConnect,
      enabled: true,
    ),
    DeviceAvailability.busy => DetailAction(
      kind: DetailKind.busy,
      label: l10n.detailInUse(occupant ?? ''),
      enabled: false,
    ),
    DeviceAvailability.stopped => DetailAction(
      kind: DetailKind.busy,
      label: l10n.deviceStopped,
      enabled: false,
    ),
    DeviceAvailability.offline => DetailAction(
      kind: DetailKind.busy,
      label: l10n.filterOffline,
      enabled: false,
    ),
  };
}

/// Detail-page shortcuts (02 §5.8). Each opens the control page, which runs
/// the tool once the stream is up; [id] is the `tool` query value.
enum QuickAction {
  install('install'),
  upload('upload'),
  apps('apps'),
  reboot('reboot');

  const QuickAction(this.id);

  final String id;

  static QuickAction? parse(String? value) {
    for (final QuickAction action in QuickAction.values) {
      if (action.id == value) return action;
    }
    return null;
  }
}

List<QuickAction> quickActions(Capabilities capabilities) {
  return <QuickAction>[
    if (capabilities.canInstallApk) QuickAction.install,
    if (capabilities.canUploadFile) QuickAction.upload,
    if (capabilities.canManageApps) QuickAction.apps,
    if (capabilities.canReboot) QuickAction.reboot,
  ];
}

String quickActionLabel(AppLocalizations l10n, QuickAction action) {
  return switch (action) {
    QuickAction.install => l10n.detailInstall,
    QuickAction.upload => l10n.detailUpload,
    QuickAction.apps => l10n.detailApps,
    QuickAction.reboot => l10n.detailReboot,
  };
}
