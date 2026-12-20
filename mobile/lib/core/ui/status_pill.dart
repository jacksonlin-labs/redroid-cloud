import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

enum StatusTone { success, warning, danger, neutral, info }

class StatusPill extends StatelessWidget {
  const StatusPill({required this.label, required this.tone, super.key});

  final String label;
  final StatusTone tone;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final (Color dot, Color fg, Color bg) = switch (tone) {
      StatusTone.success => (
        palette.success,
        palette.onSuccessContainer,
        palette.successContainer,
      ),
      StatusTone.warning => (
        palette.warning,
        palette.onWarningContainer,
        palette.warningContainer,
      ),
      StatusTone.danger => (
        palette.danger,
        palette.onDangerContainer,
        palette.dangerContainer,
      ),
      StatusTone.neutral => (
        palette.neutralDot,
        palette.textSecondary,
        palette.surfaceMuted,
      ),
      StatusTone.info => (
        palette.primary,
        palette.onPrimaryContainer,
        palette.primaryContainer,
      ),
    };
    return Semantics(
      label: label,
      child: Container(
        height: 24,
        padding: const EdgeInsets.symmetric(horizontal: RcSpace.x2),
        decoration: BoxDecoration(
          color: bg,
          borderRadius: BorderRadius.circular(RcRadius.pill),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Container(
              width: 6,
              height: 6,
              decoration: BoxDecoration(color: dot, shape: BoxShape.circle),
            ),
            const SizedBox(width: RcSpace.x1),
            // Shrinks with an ellipsis when a parent caps its width.
            Flexible(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: RcType.label.copyWith(
                  color: fg,
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
