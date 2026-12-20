import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

import 'package:redroid_mobile/features/tools/clipboard_log.dart';
import 'package:redroid_mobile/features/tools/screenshot_share.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class OpenLinkSheet extends StatefulWidget {
  const OpenLinkSheet({required this.onOpen, super.key});

  final ValueChanged<String> onOpen;

  @override
  State<OpenLinkSheet> createState() => _OpenLinkSheetState();
}

class _OpenLinkSheetState extends State<OpenLinkSheet> {
  final TextEditingController _url = TextEditingController();

  @override
  void dispose() {
    _url.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final String link = normalizeLink(_url.text);
    final bool ok = isOpenableUrl(link);
    // The control page does not resize for the keyboard; the sheet rides on it.
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(
          16,
          16,
          16,
          16 + MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            TextField(
              key: const Key('open-link-field'),
              controller: _url,
              autofocus: true,
              keyboardType: TextInputType.url,
              textInputAction: TextInputAction.go,
              autocorrect: false,
              decoration: InputDecoration(hintText: l10n.toolLinkHint),
              onChanged: (_) => setState(() {}),
              onSubmitted: (_) {
                if (ok) widget.onOpen(link);
              },
            ),
            const SizedBox(height: 12),
            FilledButton(
              key: const Key('open-link-submit'),
              onPressed: ok ? () => widget.onOpen(link) : null,
              child: Text(l10n.toolLink),
            ),
          ],
        ),
      ),
    );
  }
}

class ClipboardPanel extends StatelessWidget {
  const ClipboardPanel({
    required this.log,
    required this.onPasteLocal,
    required this.onCopy,
    super.key,
  });

  final ClipboardLog log;
  final VoidCallback onPasteLocal;
  final ValueChanged<String> onCopy;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    return SafeArea(
      child: ListView(
        shrinkWrap: true,
        children: <Widget>[
          ListTile(
            key: const Key('clipboard-paste-local'),
            title: Text(l10n.toolPasteLocal),
            onTap: onPasteLocal,
          ),
          if (log.items.isEmpty)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Text(l10n.toolClipboardEmpty),
            ),
          for (final String item in log.items)
            ListTile(
              key: Key('clipboard-item-$item'),
              title: Text(item, maxLines: 2, overflow: TextOverflow.ellipsis),
              trailing: TextButton(
                onPressed: () => onCopy(item),
                child: Text(l10n.toolCopy),
              ),
            ),
        ],
      ),
    );
  }
}

Future<bool> confirmReboot(BuildContext context) async {
  final AppLocalizations l10n = AppLocalizations.of(context);
  final bool? accepted = await showDialog<bool>(
    context: context,
    builder: (BuildContext dialogContext) {
      return AlertDialog(
        content: Text(l10n.toolRebootBody),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.moreCancel),
          ),
          TextButton(
            key: const Key('reboot-confirm'),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(
              l10n.toolRebootConfirm,
              style: TextStyle(color: RcPalette.of(dialogContext).danger),
            ),
          ),
        ],
      );
    },
  );
  return accepted == true;
}
