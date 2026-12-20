import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';

/// 02 §4 `SkeletonCard`: a device-card-sized block with a 1.2 s shimmer.
class SkeletonCard extends StatefulWidget {
  const SkeletonCard({super.key});

  @override
  State<SkeletonCard> createState() => _SkeletonCardState();
}

class _SkeletonCardState extends State<SkeletonCard>
    with SingleTickerProviderStateMixin {
  late final AnimationController _pulse = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1200),
  )..repeat(reverse: true);

  @override
  void dispose() {
    _pulse.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    Widget block(double w, double h) => Container(
      width: w,
      height: h,
      decoration: BoxDecoration(
        color: palette.surfaceMuted,
        borderRadius: BorderRadius.circular(RcRadius.sm),
      ),
    );
    return FadeTransition(
      opacity: Tween<double>(begin: 0.55, end: 1).animate(_pulse),
      child: RcCard(
        padding: const EdgeInsets.all(RcSpace.x3),
        child: SizedBox(
          height: 96,
          child: Row(
            children: <Widget>[
              block(56, 96),
              const SizedBox(width: RcSpace.x4),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    block(120, 18),
                    const SizedBox(height: RcSpace.x2),
                    block(160, 14),
                    const Spacer(),
                    block(100, 12),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class RcSheet extends StatelessWidget {
  const RcSheet({required this.title, required this.child, super.key});

  final String title;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return Material(
      color: palette.surface,
      borderRadius: const BorderRadius.vertical(
        top: Radius.circular(RcRadius.xl),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.9,
        ),
        child: Padding(
          padding: EdgeInsets.only(
            top: RcSpace.x2,
            bottom: RcSpace.x4 + MediaQuery.paddingOf(context).bottom,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              Center(
                child: Container(
                  width: 36,
                  height: 4,
                  decoration: BoxDecoration(
                    color: palette.border,
                    borderRadius: BorderRadius.circular(RcRadius.pill),
                  ),
                ),
              ),
              const SizedBox(height: RcSpace.x3),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: RcSpace.x4),
                child: Text(
                  title,
                  style: RcType.titleM.copyWith(color: palette.textPrimary),
                ),
              ),
              const SizedBox(height: RcSpace.x2),
              Flexible(child: child),
            ],
          ),
        ),
      ),
    );
  }
}

/// Content spans the sheet's full width so [ListTileRow]s line up with the
/// title; other content brings its own 16 px padding.
Future<T?> showRcSheet<T>({
  required BuildContext context,
  required String title,
  required WidgetBuilder builder,
}) {
  return showModalBottomSheet<T>(
    context: context,
    isScrollControlled: true,
    // Above the tab bar, not inside the tab's navigator.
    useRootNavigator: true,
    backgroundColor: Colors.transparent,
    builder: (BuildContext sheetContext) =>
        RcSheet(title: title, child: builder(sheetContext)),
  );
}

/// One-of-N picker in an [RcSheet]; resolves to the chosen value, or null
/// when dismissed.
Future<T?> showChoiceSheet<T>({
  required BuildContext context,
  required String title,
  required List<(T, String)> options,
  required T selected,
}) {
  return showRcSheet<T>(
    context: context,
    title: title,
    builder: (BuildContext sheetContext) {
      final RcPalette palette = RcPalette.of(sheetContext);
      return SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            for (final (T value, String label) in options)
              ListTile(
                minTileHeight: 52,
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: RcSpace.x4,
                ),
                title: Text(
                  label,
                  style: RcType.body.copyWith(
                    color: palette.textPrimary,
                    fontWeight: value == selected
                        ? FontWeight.w600
                        : FontWeight.w400,
                  ),
                ),
                trailing: value == selected
                    ? Icon(Icons.check, color: palette.primary)
                    : null,
                onTap: () => Navigator.of(sheetContext).pop(value),
              ),
          ],
        ),
      );
    },
  );
}
