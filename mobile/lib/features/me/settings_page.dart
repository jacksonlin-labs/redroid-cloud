import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/page_header.dart';
import 'package:redroid_mobile/features/me/preference_sections.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class SettingsPage extends StatelessWidget {
  const SettingsPage({super.key});

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    return Scaffold(
      key: const Key('route-settings'),
      backgroundColor: RcPalette.of(context).bg,
      body: SafeArea(
        bottom: false,
        child: ListView(
          padding: EdgeInsets.zero,
          children: <Widget>[
            RcPageHeader(title: l10n.mePrefs, onBack: () => context.pop()),
            const Padding(
              padding: EdgeInsets.fromLTRB(
                RcSpace.x4,
                0,
                RcSpace.x4,
                RcSpace.x6,
              ),
              child: PreferenceSections(),
            ),
          ],
        ),
      ),
    );
  }
}
