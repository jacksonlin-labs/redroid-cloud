import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/l10n/app_localizations.dart';

Future<void> showCrashPrompt(BuildContext context) {
  final AppLocalizations l10n = AppLocalizations.of(context);
  return showDialog<void>(
    context: context,
    builder: (BuildContext context) {
      return AlertDialog(
        title: Text(l10n.meCrashTitle),
        content: Text(l10n.meCrashBody),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(l10n.meCrashSkip),
          ),
          TextButton(
            onPressed: () {
              Navigator.of(context).pop();
              context.push('/me/diagnostics');
            },
            child: Text(l10n.meCrashUpload),
          ),
        ],
      );
    },
  );
}
