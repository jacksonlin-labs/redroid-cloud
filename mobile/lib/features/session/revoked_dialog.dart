import 'package:flutter/material.dart';

import 'package:redroid_mobile/l10n/app_localizations.dart';

bool showsRevokedDialog(String? endReason) {
  switch (endReason) {
    case 'CONTROL_SESSION_RELEASED':
    case 'CONTROL_SESSION_REVOKED':
    case 'STREAM_CLOSED_BY_CLIENT':
    case 'DEVICE_UNAVAILABLE':
    case 'SCRCPY_EXITED':
    case 'BACKPRESSURE_LIMIT':
    case 'GATEWAY_SHUTDOWN':
      return true;
    default:
      return false;
  }
}

class RevokedDialog extends StatelessWidget {
  const RevokedDialog({required this.reason, required this.onBack, super.key});

  final String reason;
  final VoidCallback onBack;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    return AlertDialog(
      content: Text(l10n.controlRevoked(reason)),
      actions: <Widget>[
        TextButton(onPressed: onBack, child: Text(l10n.connectBack)),
      ],
    );
  }
}
