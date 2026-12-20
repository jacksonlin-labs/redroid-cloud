import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';

class RcChip {
  const RcChip({
    required this.label,
    required this.selected,
    required this.onTap,
    this.count,
    this.dropdown = false,
  });

  final String label;
  final int? count;

  /// Opens a picker instead of toggling; drawn with a trailing chevron.
  final bool dropdown;
  final bool selected;
  final VoidCallback onTap;
}

class FilterChipBar extends StatelessWidget {
  const FilterChipBar({
    required this.chips,
    this.padding = EdgeInsets.zero,
    super.key,
  });

  final List<RcChip> chips;

  /// Lets the row scroll edge to edge while its first chip lines up with the
  /// page margin.
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return SizedBox(
      height: 32,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: padding,
        itemCount: chips.length,
        separatorBuilder: (BuildContext context, int index) =>
            const SizedBox(width: RcSpace.x2),
        itemBuilder: (BuildContext context, int index) {
          final RcChip chip = chips[index];
          final String text = chip.count == null
              ? chip.label
              : '${chip.label} ${chip.count}';
          return Semantics(
            button: true,
            selected: chip.selected,
            label: text,
            child: Material(
              color: chip.selected ? palette.primaryContainer : palette.surface,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(RcRadius.pill),
                side: BorderSide(
                  color: chip.selected
                      ? palette.primaryContainer
                      : palette.border,
                ),
              ),
              child: InkWell(
                onTap: () {
                  RcFeedback.selection();
                  chip.onTap();
                },
                customBorder: const StadiumBorder(),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: RcSpace.x3),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: <Widget>[
                      Text(
                        text,
                        style: RcType.label.copyWith(
                          color: chip.selected
                              ? palette.primary
                              : palette.textSecondary,
                          fontWeight: chip.selected
                              ? FontWeight.w600
                              : FontWeight.w500,
                        ),
                      ),
                      if (chip.dropdown)
                        Icon(
                          Icons.expand_more,
                          size: 16,
                          color: chip.selected
                              ? palette.primary
                              : palette.textSecondary,
                        ),
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}
