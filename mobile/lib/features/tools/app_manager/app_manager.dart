import 'dart:async';

import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class InstalledApp {
  const InstalledApp({
    required this.packageName,
    required this.name,
    required this.system,
  });

  final String packageName;
  final String name;
  final bool system;
}

final RegExp _packageName = RegExp(
  r'^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$',
);

bool validPackageName(String value) => _packageName.hasMatch(value);

/// The bridge lists `pm list packages -3`, which has no labels, so the name
/// is usually the package again. Show its last segment rather than the same
/// line twice.
String appLabel(InstalledApp app) {
  if (app.name != app.packageName) return app.name;
  final String last = app.packageName.split('.').last;
  return last.isEmpty ? app.packageName : last;
}

List<InstalledApp> parseInstalledApps(Map<String, Object?> payload) {
  final Object? raw = payload['applications'];
  if (raw is! List) return const <InstalledApp>[];
  final List<InstalledApp> apps = <InstalledApp>[];
  for (final Object? item in raw) {
    if (item is! Map) continue;
    final Map<String, Object?> json = Map<String, Object?>.from(item);
    final Object? packageName = json['packageName'];
    final Object? name = json['name'];
    if (packageName is! String || !validPackageName(packageName)) continue;
    apps.add(
      InstalledApp(
        packageName: packageName,
        name: name is String && name.isNotEmpty ? name : packageName,
        system: json['system'] == true,
      ),
    );
  }
  return apps;
}

/// Runs one app command; true when the cloud phone acknowledged it. The
/// caller reports failures itself, so the sheet only confirms successes.
typedef AppAction = Future<bool> Function(InstalledApp app);

/// App manager on the control page (02 §5.10), dark like the tool panel it
/// opens from: one row per app with the package on a single line, "open" in
/// reach and the rest behind ⋯. Uninstall and clear data are red and confirm
/// first (02 §1.4); an uninstalled app leaves the list.
class AppManagerSheet extends StatefulWidget {
  const AppManagerSheet({
    required this.apps,
    required this.onLaunch,
    required this.onStop,
    required this.onUninstall,
    this.onClear,
    super.key,
  });

  final List<InstalledApp> apps;
  final AppAction onLaunch;
  final AppAction onStop;
  final AppAction onUninstall;
  final AppAction? onClear;

  @override
  State<AppManagerSheet> createState() => _AppManagerSheetState();
}

enum _Menu { stop, clear, uninstall }

class _AppManagerSheetState extends State<AppManagerSheet> {
  static const RcPalette _p = RcPalette.dark;
  late final List<InstalledApp> _apps = List<InstalledApp>.of(widget.apps);
  final Set<String> _busy = <String>{};
  String _query = '';

  List<InstalledApp> get _visible {
    final String query = _query.trim().toLowerCase();
    if (query.isEmpty) return _apps;
    return _apps
        .where(
          (InstalledApp app) =>
              app.name.toLowerCase().contains(query) ||
              app.packageName.toLowerCase().contains(query),
        )
        .toList();
  }

  Future<void> _run(
    InstalledApp app,
    AppAction action,
    String Function(String name) done, {
    bool remove = false,
  }) async {
    setState(() => _busy.add(app.packageName));
    final bool ok = await action(app);
    if (!mounted) return;
    setState(() {
      _busy.remove(app.packageName);
      if (ok && remove) _apps.remove(app);
    });
    if (ok) {
      showRcToast(context, done(appLabel(app)), success: true, onDark: true);
    }
  }

  Future<void> _onMenu(InstalledApp app, _Menu choice) async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    switch (choice) {
      case _Menu.stop:
        await _run(app, widget.onStop, l10n.toolStopped);
      case _Menu.clear:
        final AppAction? clear = widget.onClear;
        if (clear == null) return;
        final bool accepted = await showConfirmDialog(
          context: context,
          title: l10n.toolClearTitle(appLabel(app)),
          body: l10n.toolClearConsequence,
          confirmLabel: l10n.toolClearData,
          cancelLabel: l10n.moreCancel,
        );
        if (accepted && mounted) await _run(app, clear, l10n.toolCleared);
      case _Menu.uninstall:
        final bool accepted = await showConfirmDialog(
          context: context,
          title: l10n.toolUninstallBody(appLabel(app)),
          body: l10n.toolUninstallConsequence,
          confirmLabel: l10n.toolUninstall,
          cancelLabel: l10n.moreCancel,
        );
        if (accepted && mounted) {
          await _run(
            app,
            widget.onUninstall,
            l10n.toolUninstalled,
            remove: true,
          );
        }
    }
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final List<InstalledApp> visible = _visible;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        Padding(
          padding: const EdgeInsets.fromLTRB(
            RcSpace.x4,
            0,
            RcSpace.x4,
            RcSpace.x2,
          ),
          child: Text(
            l10n.toolAppCount(_apps.length),
            style: RcType.caption.copyWith(color: _p.textTertiary),
          ),
        ),
        if (_apps.length > 6)
          Padding(
            padding: const EdgeInsets.fromLTRB(
              RcSpace.x4,
              0,
              RcSpace.x4,
              RcSpace.x2,
            ),
            child: _SearchBox(
              hint: l10n.toolAppSearch,
              onChanged: (String value) => setState(() => _query = value),
            ),
          ),
        if (_apps.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: RcSpace.x8),
            child: Text(
              l10n.toolAppsEmpty,
              textAlign: TextAlign.center,
              style: RcType.body.copyWith(color: _p.textSecondary),
            ),
          )
        else
          Flexible(
            child: ListView.separated(
              shrinkWrap: true,
              padding: const EdgeInsets.only(bottom: RcSpace.x4),
              itemCount: visible.length,
              separatorBuilder: (_, _) => Divider(
                height: 1,
                thickness: 1,
                indent: RcSpace.x4 + 40 + RcSpace.x3,
                color: _p.border,
              ),
              itemBuilder: (BuildContext context, int index) {
                final InstalledApp app = visible[index];
                return _AppRow(
                  app: app,
                  busy: _busy.contains(app.packageName),
                  canClear: widget.onClear != null,
                  onLaunch: () =>
                      unawaited(_run(app, widget.onLaunch, l10n.toolLaunched)),
                  onMenu: (_Menu choice) => unawaited(_onMenu(app, choice)),
                );
              },
            ),
          ),
      ],
    );
  }
}

class _AppRow extends StatelessWidget {
  const _AppRow({
    required this.app,
    required this.busy,
    required this.canClear,
    required this.onLaunch,
    required this.onMenu,
  });

  static const RcPalette _p = RcPalette.dark;

  final InstalledApp app;
  final bool busy;
  final bool canClear;
  final VoidCallback onLaunch;
  final ValueChanged<_Menu> onMenu;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final String label = appLabel(app);
    final String initial = label.isEmpty
        ? '?'
        : label.characters.first.toUpperCase();
    return SizedBox(
      key: Key('app-${app.packageName}'),
      height: 64,
      child: Padding(
        padding: const EdgeInsets.only(left: RcSpace.x4, right: RcSpace.x2),
        child: Row(
          children: <Widget>[
            Container(
              width: 40,
              height: 40,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: _p.surfaceMuted,
                borderRadius: BorderRadius.circular(RcRadius.md),
              ),
              child: Text(
                initial,
                style: RcType.titleM.copyWith(color: _p.textSecondary),
              ),
            ),
            const SizedBox(width: RcSpace.x3),
            Expanded(
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: RcType.body.copyWith(color: _p.textPrimary),
                  ),
                  Text(
                    app.packageName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: RcType.mono.copyWith(color: _p.textTertiary),
                  ),
                ],
              ),
            ),
            const SizedBox(width: RcSpace.x2),
            if (busy)
              const SizedBox(
                width: 72,
                child: Center(
                  child: SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  ),
                ),
              )
            else
              TextButton(
                key: Key('app-launch-${app.packageName}'),
                onPressed: onLaunch,
                style: TextButton.styleFrom(
                  backgroundColor: RcPalette.streamChip,
                  foregroundColor: _p.textPrimary,
                  minimumSize: const Size(64, 36),
                  shape: const StadiumBorder(),
                ),
                child: Text(l10n.toolLaunch, style: RcType.label),
              ),
            PopupMenuButton<_Menu>(
              key: Key('app-more-${app.packageName}'),
              enabled: !busy,
              tooltip: l10n.navMore,
              color: _p.surfaceMuted,
              icon: Icon(Icons.more_vert, color: _p.textSecondary),
              onSelected: onMenu,
              itemBuilder: (BuildContext context) => <PopupMenuEntry<_Menu>>[
                PopupMenuItem<_Menu>(
                  key: Key('app-stop-${app.packageName}'),
                  value: _Menu.stop,
                  child: _MenuLabel(Icons.stop_circle_outlined, l10n.toolStop),
                ),
                if (canClear)
                  PopupMenuItem<_Menu>(
                    key: Key('app-clear-${app.packageName}'),
                    value: _Menu.clear,
                    child: _MenuLabel(
                      Icons.cleaning_services_outlined,
                      l10n.toolClearData,
                      danger: true,
                    ),
                  ),
                PopupMenuItem<_Menu>(
                  key: Key('app-uninstall-${app.packageName}'),
                  value: _Menu.uninstall,
                  child: _MenuLabel(
                    Icons.delete_outline,
                    l10n.toolUninstall,
                    danger: true,
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _MenuLabel extends StatelessWidget {
  const _MenuLabel(this.icon, this.text, {this.danger = false});

  final IconData icon;
  final String text;
  final bool danger;

  @override
  Widget build(BuildContext context) {
    const RcPalette p = RcPalette.dark;
    final Color color = danger ? p.danger : p.textPrimary;
    return Row(
      children: <Widget>[
        Icon(icon, size: 20, color: color),
        const SizedBox(width: RcSpace.x3),
        Text(text, style: RcType.body.copyWith(color: color)),
      ],
    );
  }
}

class _SearchBox extends StatelessWidget {
  const _SearchBox({required this.hint, required this.onChanged});

  final String hint;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    const RcPalette p = RcPalette.dark;
    return SizedBox(
      height: 44,
      child: TextField(
        key: const Key('app-search'),
        onChanged: onChanged,
        style: RcType.body.copyWith(color: p.textPrimary),
        decoration: InputDecoration(
          hintText: hint,
          hintStyle: RcType.body.copyWith(color: p.textTertiary),
          prefixIcon: Icon(Icons.search, color: p.textTertiary),
          filled: true,
          fillColor: p.surfaceMuted,
          contentPadding: EdgeInsets.zero,
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(RcRadius.md),
            borderSide: BorderSide.none,
          ),
        ),
      ),
    );
  }
}
