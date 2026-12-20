import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

class FingerprintGrid extends StatelessWidget {
  const FingerprintGrid({required this.hex, super.key});

  final String hex;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final String compact = hex.replaceAll(RegExp(r'[^0-9a-fA-F]'), '');
    final List<String> groups = <String>[];
    for (int i = 0; i < 16; i++) {
      final int start = i * 4;
      if (start >= compact.length) {
        groups.add('----');
      } else {
        final int end = start + 4 > compact.length ? compact.length : start + 4;
        groups.add(
          compact.substring(start, end).padRight(4, '-').toUpperCase(),
        );
      }
    }
    return GridView.count(
      crossAxisCount: 4,
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      mainAxisSpacing: RcSpace.x2,
      crossAxisSpacing: RcSpace.x2,
      childAspectRatio: 2.2,
      children: <Widget>[
        for (final String group in groups)
          DecoratedBox(
            decoration: BoxDecoration(
              color: palette.surfaceMuted,
              borderRadius: BorderRadius.circular(6),
            ),
            child: Center(
              child: Text(
                group,
                style: RcType.mono.copyWith(color: palette.textPrimary),
              ),
            ),
          ),
      ],
    );
  }
}

int signalLitBars(int milliseconds) {
  if (milliseconds <= 50) return 3;
  if (milliseconds <= 150) return 2;
  return 1;
}

class SignalBars extends StatelessWidget {
  const SignalBars({required this.milliseconds, super.key});

  final int milliseconds;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final int lit = signalLitBars(milliseconds);
    final Color tone = milliseconds <= 50
        ? palette.success
        : (milliseconds <= 150 ? palette.warning : palette.danger);
    return Semantics(
      label: '$milliseconds',
      child: Row(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: <Widget>[
          for (int i = 1; i <= 3; i++) ...<Widget>[
            if (i > 1) const SizedBox(width: 2),
            Container(
              width: 4,
              height: 12,
              color: i <= lit ? tone : palette.surfaceMuted,
            ),
          ],
        ],
      ),
    );
  }
}
