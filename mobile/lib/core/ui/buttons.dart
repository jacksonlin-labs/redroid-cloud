import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

class RcPrimaryButton extends StatelessWidget {
  const RcPrimaryButton({
    required this.label,
    required this.onPressed,
    this.loading = false,
    this.icon,
    super.key,
  });

  final String label;
  final VoidCallback? onPressed;
  final bool loading;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final bool enabled = onPressed != null && !loading;
    return SizedBox(
      width: double.infinity,
      height: 52,
      child: FilledButton(
        onPressed: enabled ? onPressed : null,
        style: FilledButton.styleFrom(
          backgroundColor: palette.primary,
          foregroundColor: palette.onPrimary,
          disabledBackgroundColor: palette.primary.withValues(alpha: 0.5),
          disabledForegroundColor: palette.onPrimary,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(RcRadius.md),
          ),
        ),
        child: loading
            ? SizedBox(
                width: 20,
                height: 20,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  color: palette.onPrimary,
                ),
              )
            : _ButtonLabel(label: label, icon: icon),
      ),
    );
  }
}

class _ButtonLabel extends StatelessWidget {
  const _ButtonLabel({required this.label, this.icon});

  final String label;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final Text text = Text(label, style: RcType.titleM.copyWith(fontSize: 16));
    if (icon == null) return text;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: <Widget>[
        Icon(icon, size: 20),
        const SizedBox(width: RcSpace.x2),
        Flexible(child: text),
      ],
    );
  }
}

class RcSecondaryButton extends StatelessWidget {
  const RcSecondaryButton({
    required this.label,
    required this.onPressed,
    this.icon,
    super.key,
  });

  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return SizedBox(
      width: double.infinity,
      height: 52,
      child: FilledButton(
        onPressed: onPressed,
        style: FilledButton.styleFrom(
          backgroundColor: palette.surfaceMuted,
          foregroundColor: palette.textPrimary,
          disabledBackgroundColor: palette.surfaceMuted,
          disabledForegroundColor: palette.textTertiary,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(RcRadius.md),
          ),
        ),
        child: _ButtonLabel(label: label, icon: icon),
      ),
    );
  }
}

class RcDangerTextButton extends StatelessWidget {
  const RcDangerTextButton({
    required this.label,
    required this.onPressed,
    super.key,
  });

  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return TextButton(
      onPressed: onPressed,
      child: Text(label, style: RcType.label.copyWith(color: palette.danger)),
    );
  }
}
