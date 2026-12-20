import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// Shown while the token predates scope v2 (issued by 0.7): the account has
/// permissions the token lacks, so tools, tasks and admin stay hidden until
/// the user signs in again.
class ReloginBanner extends StatelessWidget {
  const ReloginBanner({required this.onRelogin, super.key});

  final VoidCallback? onRelogin;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    return Container(
      key: const Key('relogin-banner'),
      padding: const EdgeInsets.fromLTRB(
        RcSpace.x4,
        RcSpace.x3,
        RcSpace.x2,
        RcSpace.x3,
      ),
      decoration: BoxDecoration(
        color: palette.primaryContainer,
        borderRadius: BorderRadius.circular(RcRadius.lg),
      ),
      child: Row(
        children: <Widget>[
          Icon(Icons.auto_awesome_outlined, color: palette.primary),
          const SizedBox(width: RcSpace.x3),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Text(
                  l10n.reloginForFeatures,
                  style: RcType.label.copyWith(
                    color: palette.onPrimaryContainer,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  l10n.reloginBody,
                  style: RcType.caption.copyWith(
                    color: palette.onPrimaryContainer,
                  ),
                ),
              ],
            ),
          ),
          TextButton(
            key: const Key('relogin-action'),
            onPressed: onRelogin,
            style: TextButton.styleFrom(
              foregroundColor: palette.primary,
              minimumSize: const Size(44, 44),
            ),
            child: Text(
              l10n.reloginAction,
              style: RcType.label.copyWith(fontWeight: FontWeight.w700),
            ),
          ),
        ],
      ),
    );
  }
}
