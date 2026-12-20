import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';

/// Tab page title (02 §2.2 `display`) with icon actions on the right. Pages
/// put it first in a scroll view inside `SafeArea(bottom: false)`, so content
/// never scrolls under the transparent status bar.
class RcPageHeader extends StatelessWidget {
  const RcPageHeader({
    required this.title,
    this.actions = const <Widget>[],
    this.onBack,
    super.key,
  });

  final String title;
  final List<Widget> actions;
  final VoidCallback? onBack;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return Padding(
      padding: EdgeInsets.fromLTRB(
        onBack == null ? RcSpace.x4 : RcSpace.x1,
        RcSpace.x3,
        RcSpace.x3,
        RcSpace.x2,
      ),
      child: Row(
        children: <Widget>[
          if (onBack != null)
            RcIconButton(
              icon: Icons.chevron_left,
              label: MaterialLocalizations.of(context).backButtonTooltip,
              onPressed: onBack,
              size: 24,
            ),
          Expanded(
            child: Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: onBack == null
                  ? RcType.display.copyWith(
                      color: palette.textPrimary,
                      fontWeight: FontWeight.w800,
                      letterSpacing: -0.4,
                    )
                  : RcType.titleM.copyWith(color: palette.textPrimary),
            ),
          ),
          ...actions,
        ],
      ),
    );
  }
}

/// 40×40 icon button with the 0.92 press scale (02 §2.3). [filled] draws the
/// `surface` tile used for the selected view toggle.
class RcIconButton extends StatefulWidget {
  const RcIconButton({
    required this.icon,
    required this.label,
    required this.onPressed,
    this.filled = false,
    this.color,
    this.background,
    this.size = 22,
    super.key,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onPressed;
  final bool filled;
  final Color? color;
  final Color? background;
  final double size;

  @override
  State<RcIconButton> createState() => _RcIconButtonState();
}

class _RcIconButtonState extends State<RcIconButton> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final bool dark = Theme.of(context).brightness == Brightness.dark;
    final Color? fill =
        widget.background ?? (widget.filled ? palette.surface : null);
    return Semantics(
      button: true,
      label: widget.label,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: widget.onPressed == null
            ? null
            : (_) => setState(() => _down = true),
        onTapCancel: () => setState(() => _down = false),
        onTapUp: (_) => setState(() => _down = false),
        onTap: widget.onPressed == null
            ? null
            : () {
                RcFeedback.selection();
                widget.onPressed!();
              },
        child: AnimatedScale(
          scale: _down ? 0.92 : 1,
          duration: RcMotion.fast,
          curve: RcMotion.standard,
          child: SizedBox(
            width: 44,
            height: 44,
            child: Center(
              child: Container(
                width: 40,
                height: 40,
                decoration: fill == null
                    ? null
                    : BoxDecoration(
                        color: fill,
                        borderRadius: BorderRadius.circular(RcRadius.md),
                        boxShadow: widget.filled && !dark
                            ? RcElevation.lightCard
                            : null,
                      ),
                child: Icon(
                  widget.icon,
                  size: widget.size,
                  color: widget.color ?? palette.textPrimary,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
