import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class LegalPage extends StatefulWidget {
  const LegalPage({required this.kind, super.key});

  final String kind;

  @override
  State<LegalPage> createState() => _LegalPageState();
}

class _LegalPageState extends State<LegalPage> {
  late final Future<String> _text = _load();

  Future<String> _load() {
    final String language = Localizations.localeOf(context).languageCode == 'en'
        ? 'en'
        : 'zh';
    final String kind = widget.kind == 'privacy' ? 'privacy' : 'terms';
    return rootBundle.loadString('assets/legal/$kind.$language.md');
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(
        title: Text(
          widget.kind == 'privacy' ? l10n.privacyTitle : l10n.termsTitle,
        ),
      ),
      body: FutureBuilder<String>(
        future: _text,
        builder: (BuildContext context, AsyncSnapshot<String> snapshot) {
          return SingleChildScrollView(
            padding: const EdgeInsets.all(RcSpace.lg),
            child: Text(snapshot.data ?? ''),
          );
        },
      ),
    );
  }
}
