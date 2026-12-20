import 'dart:async';

import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

class RcToast extends StatelessWidget {
  const RcToast({
    required this.message,
    required this.success,
    this.onDark,
    super.key,
  });

  final String message;
  final bool success;

  /// Over an always-dark surface (control page sheets) the page theme says
  /// nothing about what is underneath; true forces the light toast.
  final bool? onDark;

  @override
  Widget build(BuildContext context) {
    final bool dark = onDark ?? Theme.of(context).brightness == Brightness.dark;
    final RcPalette inverted = dark ? RcPalette.light : RcPalette.dark;
    return Material(
      color: inverted.surface,
      borderRadius: BorderRadius.circular(RcRadius.md),
      child: Padding(
        padding: const EdgeInsets.symmetric(
          horizontal: RcSpace.x4,
          vertical: RcSpace.x3,
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Icon(
              success ? Icons.check_circle : Icons.error,
              color: success ? inverted.success : inverted.danger,
            ),
            const SizedBox(width: RcSpace.x2),
            Flexible(
              child: Text(
                message,
                style: RcType.body.copyWith(color: inverted.textPrimary),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

void showRcToast(
  BuildContext context,
  String message, {
  required bool success,
  bool? onDark,
}) {
  final OverlayState overlay = Overlay.of(context);
  late final OverlayEntry entry;
  entry = OverlayEntry(
    builder: (BuildContext context) {
      return Positioned(
        left: RcSpace.x4,
        right: RcSpace.x4,
        bottom: RcSpace.x8,
        child: RcToast(message: message, success: success, onDark: onDark),
      );
    },
  );
  overlay.insert(entry);
  unawaited(
    Future<void>.delayed(const Duration(milliseconds: 2500), () {
      entry.remove();
    }),
  );
}

class ConfirmDialog extends StatelessWidget {
  const ConfirmDialog({
    required this.title,
    required this.body,
    required this.confirmLabel,
    required this.cancelLabel,
    super.key,
  });

  final String title;
  final String body;
  final String confirmLabel;
  final String cancelLabel;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return AlertDialog(
      backgroundColor: palette.surface,
      title: Text(
        title,
        style: RcType.titleM.copyWith(color: palette.textPrimary),
      ),
      content: Text(
        body,
        style: RcType.body.copyWith(color: palette.textSecondary),
      ),
      actions: <Widget>[
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          child: Text(cancelLabel),
        ),
        TextButton(
          onPressed: () => Navigator.of(context).pop(true),
          child: Text(confirmLabel, style: TextStyle(color: palette.danger)),
        ),
      ],
    );
  }
}

Future<bool> showConfirmDialog({
  required BuildContext context,
  required String title,
  required String body,
  required String confirmLabel,
  required String cancelLabel,
}) async {
  final bool? accepted = await showDialog<bool>(
    context: context,
    builder: (BuildContext context) {
      return ConfirmDialog(
        title: title,
        body: body,
        confirmLabel: confirmLabel,
        cancelLabel: cancelLabel,
      );
    },
  );
  return accepted ?? false;
}
