import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

String licenseEditionLabel(AppLocalizations l10n, String? edition) {
  return switch (edition) {
    'standard' => l10n.adminEditionStandard,
    'professional' => l10n.adminEditionProfessional,
    'enterprise' => l10n.adminEditionEnterprise,
    _ => l10n.adminUnlicensed,
  };
}

String licenseStateLabel(AppLocalizations l10n, String state) {
  return switch (state) {
    'valid' => l10n.adminStateValid,
    'expiring' => l10n.adminStateExpiring,
    'grace' => l10n.adminStateGrace,
    'expired' => l10n.adminStateExpired,
    'invalid' => l10n.adminStateInvalid,
    _ => l10n.adminUnlicensed,
  };
}

StatusTone licenseStateTone(String state) {
  return switch (state) {
    'valid' => StatusTone.success,
    'expiring' || 'grace' => StatusTone.warning,
    'expired' || 'invalid' => StatusTone.danger,
    _ => StatusTone.neutral,
  };
}

/// One line for About: "Professional · Valid", or just "Not licensed".
String licenseSummary(AppLocalizations l10n, String? state, String? edition) {
  if (state == null || state == 'unlicensed' || edition == null) {
    return l10n.adminUnlicensed;
  }
  return '${licenseEditionLabel(l10n, edition)} · '
      '${licenseStateLabel(l10n, state)}';
}
