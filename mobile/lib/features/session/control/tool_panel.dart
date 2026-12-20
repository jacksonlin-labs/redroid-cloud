import 'dart:async';

import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/features/stream/nav/nav_mode.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

const int keycodeVolumeUp = 24;
const int keycodeVolumeDown = 25;
const int keycodePower = 26;

/// 02 §5.10 tool panel, always dark: quality and sound on top, a 4-column
/// grid of 72 pt tiles (a tool without its capability is left out and the
/// rest move up), then disconnect and release.
class ToolPanel extends StatefulWidget {
  const ToolPanel({
    required this.profile,
    required this.soundOn,
    required this.debugOn,
    required this.onProfile,
    required this.onSound,
    required this.onVolumeUp,
    required this.onVolumeDown,
    required this.onPower,
    required this.onPaste,
    required this.onDebug,
    required this.onDisconnect,
    required this.onRelease,
    this.navMode = NavMode.bar,
    this.onNavMode,
    this.automatic = false,
    this.onAutomatic,
    this.delayMs,
    this.onKeyboard,
    this.onSwitchDevice,
    this.onScreenshot,
    this.onClipboard,
    this.onOpenLink,
    this.onReboot,
    this.onInstall,
    this.onUpload,
    this.onApps,
    this.channelClosed = false,
    this.onRetryChannel,
    super.key,
  });

  final StreamProfile profile;
  final bool soundOn;
  final bool debugOn;
  final ValueChanged<StreamProfile> onProfile;
  final ValueChanged<bool> onSound;
  final VoidCallback onVolumeUp;
  final VoidCallback onVolumeDown;
  final VoidCallback onPower;
  final VoidCallback onPaste;
  final ValueChanged<bool> onDebug;
  final VoidCallback onDisconnect;
  final VoidCallback onRelease;
  final NavMode navMode;
  final ValueChanged<NavMode>? onNavMode;
  final bool automatic;
  final VoidCallback? onAutomatic;
  final int? delayMs;
  final VoidCallback? onKeyboard;
  final VoidCallback? onSwitchDevice;
  final VoidCallback? onScreenshot;
  final VoidCallback? onClipboard;
  final VoidCallback? onOpenLink;
  final VoidCallback? onReboot;
  final VoidCallback? onInstall;
  final VoidCallback? onUpload;
  final VoidCallback? onApps;
  final bool channelClosed;
  final VoidCallback? onRetryChannel;

  @override
  State<ToolPanel> createState() => _ToolPanelState();
}

enum _Drawer { none, power, nav }

class _ToolPanelState extends State<ToolPanel> {
  static const RcPalette _p = RcPalette.dark;
  _Drawer _drawer = _Drawer.none;
  late bool _sound = widget.soundOn;
  late bool _debug = widget.debugOn;

  void _toggle(_Drawer drawer) {
    setState(() => _drawer = _drawer == drawer ? _Drawer.none : drawer);
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final List<_Tile> tiles = <_Tile>[
      if (widget.onKeyboard != null)
        _Tile(
          'tool-keyboard',
          Icons.keyboard_alt_outlined,
          l10n.navKeyboard,
          widget.onKeyboard!,
        ),
      if (widget.onScreenshot != null)
        _Tile(
          'tool-screenshot',
          Icons.photo_camera_outlined,
          l10n.toolScreenshot,
          widget.onScreenshot!,
        ),
      if (widget.onClipboard != null)
        _Tile(
          'tool-clipboard',
          Icons.content_paste_outlined,
          l10n.toolClipboard,
          widget.onClipboard!,
        )
      else
        _Tile(
          'more-paste',
          Icons.content_paste_go_outlined,
          l10n.morePaste,
          widget.onPaste,
        ),
      if (widget.onOpenLink != null)
        _Tile('tool-link', Icons.link, l10n.toolLink, widget.onOpenLink!),
      if (widget.onInstall != null)
        _Tile(
          'tool-install',
          Icons.inventory_2_outlined,
          l10n.detailInstall,
          widget.onInstall!,
        ),
      if (widget.onUpload != null)
        _Tile(
          'tool-upload',
          Icons.upload_outlined,
          l10n.detailUpload,
          widget.onUpload!,
        ),
      if (widget.onApps != null)
        _Tile(
          'tool-apps',
          Icons.apps_outlined,
          l10n.detailApps,
          widget.onApps!,
        ),
      if (widget.onReboot != null)
        _Tile(
          'tool-reboot',
          Icons.restart_alt,
          l10n.toolReboot,
          widget.onReboot!,
        ),
      if (widget.onSwitchDevice != null)
        _Tile(
          'switch-device',
          Icons.swap_horiz,
          l10n.switchDevice,
          widget.onSwitchDevice!,
        ),
      if (widget.onNavMode != null)
        _Tile(
          'tool-nav',
          Icons.call_to_action_outlined,
          l10n.meNavMode,
          () => _toggle(_Drawer.nav),
          selected: _drawer == _Drawer.nav,
        ),
      _Tile('more-debug', Icons.bug_report_outlined, l10n.moreDebug, () {
        setState(() => _debug = !_debug);
        widget.onDebug(_debug);
      }, selected: _debug),
      _Tile(
        'tool-power',
        Icons.power_settings_new,
        l10n.morePower,
        () => _toggle(_Drawer.power),
        selected: _drawer == _Drawer.power,
      ),
    ];
    final int? delay = widget.delayMs;
    return SafeArea(
      top: false,
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(
          RcSpace.x4,
          0,
          RcSpace.x4,
          RcSpace.x4,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            if (widget.channelClosed)
              Padding(
                padding: const EdgeInsets.only(bottom: RcSpace.x3),
                child: Material(
                  color: _p.dangerContainer,
                  borderRadius: BorderRadius.circular(RcRadius.md),
                  child: InkWell(
                    key: const Key('tool-channel-closed'),
                    borderRadius: BorderRadius.circular(RcRadius.md),
                    onTap: widget.onRetryChannel,
                    child: Padding(
                      padding: const EdgeInsets.all(RcSpace.x3),
                      child: Text(
                        l10n.toolChannelClosed,
                        style: RcType.label.copyWith(
                          color: _p.onDangerContainer,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            Row(
              children: <Widget>[
                Text(
                  l10n.toolQuality,
                  style: RcType.label.copyWith(color: _p.textSecondary),
                ),
                const Spacer(),
                if (delay != null)
                  Text(
                    l10n.statusDelay(delay),
                    style: RcType.mono.copyWith(color: _p.textSecondary),
                  ),
              ],
            ),
            const SizedBox(height: RcSpace.x2),
            _QualitySegments(
              profile: widget.profile,
              automatic: widget.automatic,
              onAutomatic: widget.onAutomatic,
              onProfile: widget.onProfile,
            ),
            const SizedBox(height: RcSpace.x2),
            Row(
              children: <Widget>[
                Icon(Icons.volume_up_outlined, color: _p.textPrimary, size: 20),
                const SizedBox(width: RcSpace.x2),
                Text(
                  l10n.moreSound,
                  style: RcType.body.copyWith(color: _p.textPrimary),
                ),
                const Spacer(),
                Switch(
                  key: const Key('more-sound'),
                  value: _sound,
                  onChanged: (bool on) {
                    setState(() => _sound = on);
                    widget.onSound(on);
                  },
                ),
              ],
            ),
            const SizedBox(height: RcSpace.x2),
            LayoutBuilder(
              builder: (BuildContext context, BoxConstraints constraints) {
                const double gap = RcSpace.x2;
                final double side = (constraints.maxWidth - gap * 3) / 4;
                return Wrap(
                  spacing: gap,
                  runSpacing: gap,
                  children: <Widget>[
                    for (final _Tile tile in tiles)
                      SizedBox(
                        width: side,
                        height: 72,
                        child: _TileButton(tile: tile),
                      ),
                  ],
                );
              },
            ),
            if (_drawer == _Drawer.power)
              _DrawerRow(
                children: <Widget>[
                  _Pill('more-volume-up', l10n.moreVolumeUp, widget.onVolumeUp),
                  _Pill(
                    'more-volume-down',
                    l10n.moreVolumeDown,
                    widget.onVolumeDown,
                  ),
                  _Pill('more-power', l10n.morePower, widget.onPower),
                ],
              ),
            if (_drawer == _Drawer.nav && widget.onNavMode != null)
              _DrawerRow(
                children: <Widget>[
                  for (final NavMode mode in const <NavMode>[
                    NavMode.bar,
                    NavMode.ball,
                    NavMode.immersive,
                  ])
                    _Pill(
                      'nav-mode-${navModeName(mode)}',
                      _modeLabel(l10n, mode),
                      () => widget.onNavMode!(mode),
                      selected: widget.navMode == mode,
                    ),
                ],
              ),
            const SizedBox(height: RcSpace.x4),
            Row(
              children: <Widget>[
                Expanded(
                  child: _Action(
                    key: const Key('more-disconnect'),
                    title: l10n.moreDisconnect,
                    subtitle: l10n.moreDisconnectHint,
                    background: _p.surfaceMuted,
                    foreground: _p.textPrimary,
                    onTap: widget.onDisconnect,
                  ),
                ),
                const SizedBox(width: RcSpace.x3),
                Expanded(
                  child: _Action(
                    key: const Key('more-release'),
                    title: l10n.moreRelease,
                    background: _p.dangerContainer,
                    foreground: _p.danger,
                    onTap: () => unawaited(_confirmRelease(context)),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _confirmRelease(BuildContext context) async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool? accepted = await showDialog<bool>(
      context: context,
      builder: (BuildContext dialogContext) {
        return AlertDialog(
          content: Text(l10n.moreReleaseBody),
          actions: <Widget>[
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: Text(l10n.moreCancel),
            ),
            TextButton(
              key: const Key('release-confirm'),
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: Text(
                l10n.moreReleaseConfirm,
                style: TextStyle(color: RcPalette.of(dialogContext).danger),
              ),
            ),
          ],
        );
      },
    );
    if (accepted == true) widget.onRelease();
  }
}

/// Header of the dark tool sheet: drag handle and "Tools".
class ToolPanelSheet extends StatelessWidget {
  const ToolPanelSheet({required this.child, this.title, super.key});

  final Widget child;

  /// Defaults to the tool panel's own title.
  final String? title;

  @override
  Widget build(BuildContext context) {
    const RcPalette p = RcPalette.dark;
    return Material(
      color: p.surface,
      borderRadius: const BorderRadius.vertical(
        top: Radius.circular(RcRadius.xl),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.9,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            const SizedBox(height: RcSpace.x2),
            Center(
              child: Container(
                width: 36,
                height: 4,
                decoration: BoxDecoration(
                  color: p.border,
                  borderRadius: BorderRadius.circular(RcRadius.pill),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                RcSpace.x4,
                RcSpace.x3,
                RcSpace.x4,
                RcSpace.x3,
              ),
              child: Text(
                title ?? AppLocalizations.of(context).navMore,
                style: RcType.titleM.copyWith(color: p.textPrimary),
              ),
            ),
            Flexible(child: child),
          ],
        ),
      ),
    );
  }
}

class _QualitySegments extends StatelessWidget {
  const _QualitySegments({
    required this.profile,
    required this.automatic,
    required this.onAutomatic,
    required this.onProfile,
  });

  final StreamProfile profile;
  final bool automatic;
  final VoidCallback? onAutomatic;
  final ValueChanged<StreamProfile> onProfile;

  @override
  Widget build(BuildContext context) {
    const RcPalette p = RcPalette.dark;
    final AppLocalizations l10n = AppLocalizations.of(context);
    Widget segment(Key key, String label, bool selected, VoidCallback? onTap) {
      return Expanded(
        child: InkWell(
          key: key,
          onTap: onTap,
          borderRadius: BorderRadius.circular(RcRadius.sm),
          child: AnimatedContainer(
            duration: RcMotion.fast,
            height: 36,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: selected ? p.bg : null,
              borderRadius: BorderRadius.circular(RcRadius.sm),
            ),
            child: Text(
              label,
              style: RcType.label.copyWith(
                color: selected ? p.textPrimary : p.textSecondary,
                fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
              ),
            ),
          ),
        ),
      );
    }

    return Container(
      padding: const EdgeInsets.all(RcSpace.x1),
      decoration: BoxDecoration(
        color: p.surfaceMuted,
        borderRadius: BorderRadius.circular(RcRadius.md),
      ),
      child: Row(
        children: <Widget>[
          if (onAutomatic != null)
            segment(
              const Key('quality-auto'),
              l10n.qualityAutomatic,
              automatic,
              onAutomatic,
            ),
          segment(
            const Key('quality-smooth'),
            l10n.qualitySmooth,
            !automatic && profile == StreamProfile.smooth,
            () => onProfile(StreamProfile.smooth),
          ),
          segment(
            const Key('quality-standard'),
            l10n.qualityStandard,
            !automatic && profile == StreamProfile.standard,
            () => onProfile(StreamProfile.standard),
          ),
          segment(
            const Key('quality-high'),
            l10n.qualityHigh,
            !automatic && profile == StreamProfile.high,
            () => onProfile(StreamProfile.high),
          ),
        ],
      ),
    );
  }
}

class _Tile {
  const _Tile(
    this.key,
    this.icon,
    this.label,
    this.onTap, {
    this.selected = false,
  });

  final String key;
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool selected;
}

class _TileButton extends StatelessWidget {
  const _TileButton({required this.tile});

  final _Tile tile;

  @override
  Widget build(BuildContext context) {
    const RcPalette p = RcPalette.dark;
    return Material(
      color: tile.selected ? p.primaryContainer : p.surfaceMuted,
      borderRadius: BorderRadius.circular(RcRadius.md),
      child: InkWell(
        key: Key(tile.key),
        borderRadius: BorderRadius.circular(RcRadius.md),
        onTap: tile.onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: RcSpace.x1),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: <Widget>[
              Icon(tile.icon, size: 24, color: p.textPrimary),
              const SizedBox(height: 6),
              Text(
                tile.label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: RcType.caption.copyWith(color: p.textPrimary),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DrawerRow extends StatelessWidget {
  const _DrawerRow({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: RcSpace.x2),
      child: Row(
        children: <Widget>[
          for (int i = 0; i < children.length; i++) ...<Widget>[
            if (i > 0) const SizedBox(width: RcSpace.x2),
            Expanded(child: children[i]),
          ],
        ],
      ),
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill(this.id, this.label, this.onTap, {this.selected = false});

  final String id;
  final String label;
  final VoidCallback onTap;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    const RcPalette p = RcPalette.dark;
    return Material(
      color: selected ? p.primaryContainer : p.surfaceMuted,
      borderRadius: BorderRadius.circular(RcRadius.pill),
      child: InkWell(
        key: Key(id),
        customBorder: const StadiumBorder(),
        onTap: onTap,
        child: SizedBox(
          height: 40,
          child: Center(
            child: Text(
              label,
              style: RcType.label.copyWith(color: p.textPrimary),
            ),
          ),
        ),
      ),
    );
  }
}

class _Action extends StatelessWidget {
  const _Action({
    required this.title,
    required this.background,
    required this.foreground,
    required this.onTap,
    this.subtitle,
    super.key,
  });

  final String title;
  final String? subtitle;
  final Color background;
  final Color foreground;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: background,
      borderRadius: BorderRadius.circular(RcRadius.md),
      child: InkWell(
        borderRadius: BorderRadius.circular(RcRadius.md),
        onTap: onTap,
        child: SizedBox(
          height: 52,
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: <Widget>[
              Text(
                title,
                style: RcType.body.copyWith(
                  color: foreground,
                  fontWeight: FontWeight.w600,
                ),
              ),
              if (subtitle != null)
                Text(
                  subtitle!,
                  style: RcType.caption.copyWith(
                    color: RcPalette.dark.textSecondary,
                    fontSize: 11,
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

String _modeLabel(AppLocalizations l10n, NavMode mode) {
  return switch (mode) {
    NavMode.bar => l10n.meNavBar,
    NavMode.side => l10n.meNavSide,
    NavMode.ball => l10n.meNavBall,
    NavMode.immersive => l10n.meNavImmersive,
  };
}
