import 'package:flutter/material.dart';

import 'package:redroid_mobile/l10n/app_localizations.dart';

class ContactPage extends StatelessWidget {
  const ContactPage({super.key});

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.meContact)),
      body: Center(child: Text(l10n.meContactBody)),
    );
  }
}
