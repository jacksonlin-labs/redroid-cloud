import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart' as rc;

const int keycodeBack = 4;
const int keycodeHome = 3;
const int keycodeRecents = 187;

/// Android KEY presses for the floating navigation bar. Each kind has its own seq.
class NavKeys {
  int _seq = 0;

  rc.Key back() => _press(keycodeBack);

  rc.Key home() => _press(keycodeHome);

  rc.Key recents() => _press(keycodeRecents);

  rc.Key hardware(int keycode) => _press(keycode);

  rc.Key _press(int keycode) {
    final int seq = _seq;
    _seq = (_seq + 1) & 0xffff;
    return rc.Key(
      seq: seq,
      action: rc.RcKeyAction.press,
      keycode: keycode,
      metaState: 0,
    );
  }
}

class StreamNavBar extends StatelessWidget {
  const StreamNavBar({
    required this.landscape,
    this.onBack,
    this.onHome,
    this.onRecents,
    this.onKeyboard,
    this.onMore,
    this.inline = false,
    super.key,
  });

  final bool landscape;
  final VoidCallback? onBack;
  final VoidCallback? onHome;
  final VoidCallback? onRecents;
  final VoidCallback? onKeyboard;
  final VoidCallback? onMore;
  final bool inline;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final EdgeInsets padding = MediaQuery.paddingOf(context);
    final List<Widget> buttons = _buttons(l10n);
    // 02 §5.10: 52 pt, xl corners, streamOverlay with a 20 px blur. Portrait
    // spans the width (16 pt margins); landscape stands on the right.
    final Widget bar = ClipRRect(
      borderRadius: BorderRadius.circular(RcRadius.xl),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
        child: DecoratedBox(
          key: const Key('stream-nav-bar'),
          decoration: const BoxDecoration(color: RcPalette.streamOverlay),
          child: Listener(
            behavior: HitTestBehavior.opaque,
            child: landscape
                ? SizedBox(
                    width: 52,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: buttons,
                      ),
                    ),
                  )
                : SizedBox(
                    height: 52,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 6),
                      child: Row(
                        mainAxisSize: inline
                            ? MainAxisSize.min
                            : MainAxisSize.max,
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: buttons,
                      ),
                    ),
                  ),
          ),
        ),
      ),
    );
    if (inline) return bar;
    if (landscape) {
      return Positioned(
        top: padding.top + RcSpace.x3,
        bottom: padding.bottom + RcSpace.x3,
        right: padding.right + RcSpace.x2,
        child: Align(alignment: Alignment.centerRight, child: bar),
      );
    }
    return Positioned(
      left: RcSpace.x4,
      right: RcSpace.x4,
      bottom: padding.bottom + RcSpace.x2,
      child: bar,
    );
  }

  List<Widget> _buttons(AppLocalizations l10n) {
    return <Widget>[
      _NavButton(
        key: const Key('nav-keyboard'),
        icon: Icons.keyboard_alt_outlined,
        label: l10n.navKeyboard,
        onPressed: onKeyboard,
      ),
      _NavButton(
        key: const Key('nav-back'),
        icon: Icons.arrow_back_ios_new_rounded,
        label: l10n.navBack,
        onPressed: onBack,
      ),
      _NavButton(
        key: const Key('nav-home'),
        icon: Icons.circle_outlined,
        label: l10n.navHome,
        onPressed: onHome,
      ),
      _NavButton(
        key: const Key('nav-recents'),
        icon: Icons.crop_square_rounded,
        label: l10n.navRecents,
        onPressed: onRecents,
      ),
      _NavButton(
        key: const Key('nav-more'),
        icon: Icons.grid_view_rounded,
        label: l10n.navMore,
        onPressed: onMore,
      ),
    ];
  }
}

class _NavButton extends StatefulWidget {
  const _NavButton({
    required this.icon,
    required this.label,
    required this.onPressed,
    super.key,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onPressed;

  @override
  State<_NavButton> createState() => _NavButtonState();
}

class _NavButtonState extends State<_NavButton> {
  bool _pressed = false;

  void _down(PointerDownEvent event) {
    setState(() => _pressed = true);
    HapticFeedback.selectionClick();
    widget.onPressed?.call();
  }

  void _up(PointerEvent event) {
    if (!_pressed) return;
    setState(() => _pressed = false);
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: widget.label,
      child: Listener(
        behavior: HitTestBehavior.opaque,
        onPointerDown: _down,
        onPointerUp: _up,
        onPointerCancel: _up,
        child: SizedBox(
          width: 48,
          height: 44,
          child: AnimatedScale(
            scale: _pressed ? 0.92 : 1,
            duration: RcMotion.fast,
            curve: RcMotion.curve,
            child: Icon(
              widget.icon,
              color: RcPalette.streamOnOverlay,
              size: 22,
            ),
          ),
        ),
      ),
    );
  }
}
