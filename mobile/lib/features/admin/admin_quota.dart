import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';

StatusTone quotaTone(int used, int total) {
  if (total <= 0) return StatusTone.neutral;
  if (used / total > 0.9) return StatusTone.warning;
  return StatusTone.success;
}

/// 02 §5.14 quota row: label and "used / total", then an 8 pt bar that
/// turns warning above 90 %.
class QuotaBar extends StatelessWidget {
  const QuotaBar({
    required this.label,
    required this.used,
    required this.total,
    this.value,
    super.key,
  });

  final String label;
  final int used;
  final int total;
  final String? value;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final StatusTone tone = quotaTone(used, total);
    final double fraction = total <= 0 ? 0 : used / total;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: RcSpace.x2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          Row(
            children: <Widget>[
              Expanded(
                child: Text(
                  label,
                  style: RcType.label.copyWith(color: palette.textPrimary),
                ),
              ),
              if (value != null)
                Text(
                  value!,
                  style: RcType.label.copyWith(color: palette.textSecondary),
                ),
            ],
          ),
          const SizedBox(height: 6),
          ClipRRect(
            borderRadius: BorderRadius.circular(RcRadius.pill),
            child: LinearProgressIndicator(
              key: Key('quota-${tone.name}'),
              minHeight: 8,
              value: fraction.clamp(0, 1),
              backgroundColor: palette.surfaceMuted,
              color: tone == StatusTone.warning
                  ? palette.warning
                  : palette.primary,
            ),
          ),
        ],
      ),
    );
  }
}
