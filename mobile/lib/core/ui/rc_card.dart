import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

abstract final class RcFeedback {
  static bool hapticsEnabled = true;

  static void selection() {
    if (!hapticsEnabled) return;
    HapticFeedback.selectionClick();
  }
}

class RcCard extends StatefulWidget {
  const RcCard({
    required this.child,
    this.onTap,
    this.padding = const EdgeInsets.all(RcSpace.x4),
    super.key,
  });

  final Widget child;
  final VoidCallback? onTap;
  final EdgeInsetsGeometry padding;

  @override
  State<RcCard> createState() => _RcCardState();
}

class _RcCardState extends State<RcCard> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final bool dark = Theme.of(context).brightness == Brightness.dark;
    return GestureDetector(
      onTapDown: widget.onTap == null
          ? null
          : (_) => setState(() => _down = true),
      onTapCancel: () => setState(() => _down = false),
      onTapUp: (_) => setState(() => _down = false),
      onTap: widget.onTap == null
          ? null
          : () {
              RcFeedback.selection();
              widget.onTap!();
            },
      child: AnimatedScale(
        scale: _down ? 0.97 : 1,
        duration: RcMotion.fast,
        curve: RcMotion.standard,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: palette.surface,
            borderRadius: BorderRadius.circular(RcRadius.lg),
            border: Border.all(color: palette.border),
            boxShadow: dark ? RcElevation.darkCard : RcElevation.lightCard,
          ),
          child: Padding(padding: widget.padding, child: widget.child),
        ),
      ),
    );
  }
}
