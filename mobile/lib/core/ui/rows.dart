import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

/// A settings row (02 §4 `ListTileRow`): 36×36 muted icon tile, title,
/// optional value, chevron / switch. Put rows in an [RcGroupCard].
class ListTileRow extends StatelessWidget {
  const ListTileRow({
    required this.title,
    this.value,
    this.leading,
    this.trailing,
    this.onTap,
    this.danger = false,
    this.badge = false,
    super.key,
  });

  final String title;
  final String? value;
  final Widget? leading;
  final Widget? trailing;
  final VoidCallback? onTap;
  final bool danger;

  /// A red dot after [value], e.g. "update available".
  final bool badge;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final Color ink = danger ? palette.danger : palette.textPrimary;
    return Material(
      type: MaterialType.transparency,
      child: InkWell(
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 56),
          child: Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: RcSpace.x4,
              vertical: RcSpace.x2,
            ),
            child: Row(
              children: <Widget>[
                if (leading != null) ...<Widget>[
                  Container(
                    width: 36,
                    height: 36,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: palette.surfaceMuted,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: IconTheme(
                      data: IconThemeData(
                        size: 20,
                        color: danger ? palette.danger : palette.textSecondary,
                      ),
                      child: leading!,
                    ),
                  ),
                  const SizedBox(width: RcSpace.x3),
                ],
                Expanded(
                  child: Text(
                    title,
                    style: RcType.body.copyWith(
                      color: ink,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ),
                // Tight, not loose: a loose Flexible leaves its unused share
                // after a short value, which pushed the chevron off the
                // right edge on rows that show one.
                if (value != null)
                  Flexible(
                    fit: FlexFit.tight,
                    child: Text(
                      value!,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      textAlign: TextAlign.end,
                      style: RcType.body.copyWith(
                        fontSize: 14,
                        color: palette.textSecondary,
                      ),
                    ),
                  ),
                if (badge)
                  Container(
                    width: 8,
                    height: 8,
                    margin: const EdgeInsets.only(left: RcSpace.x2),
                    decoration: BoxDecoration(
                      color: palette.danger,
                      shape: BoxShape.circle,
                    ),
                  ),
                if (trailing != null) ...<Widget>[
                  const SizedBox(width: RcSpace.x2),
                  trailing!,
                ],
                if (onTap != null && trailing == null) ...<Widget>[
                  const SizedBox(width: RcSpace.x1),
                  Icon(
                    Icons.chevron_right,
                    size: 20,
                    color: palette.textTertiary,
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Rows in one rounded `surface` card, separated by 1 px `border` lines.
class RcGroupCard extends StatelessWidget {
  const RcGroupCard({required this.children, super.key});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final bool dark = Theme.of(context).brightness == Brightness.dark;
    return Container(
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: palette.surface,
        borderRadius: BorderRadius.circular(RcRadius.lg),
        border: Border.all(color: palette.border),
        boxShadow: dark ? RcElevation.darkCard : RcElevation.lightCard,
      ),
      child: Column(
        children: <Widget>[
          for (int i = 0; i < children.length; i++) ...<Widget>[
            if (i > 0) Divider(height: 1, thickness: 1, color: palette.border),
            children[i],
          ],
        ],
      ),
    );
  }
}

/// Section label above a group card (02 §4 `SectionHeader`, page variant).
class RcSectionLabel extends StatelessWidget {
  const RcSectionLabel(this.text, {this.top = RcSpace.x5, super.key});

  final String text;
  final double top;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return Padding(
      padding: EdgeInsets.fromLTRB(RcSpace.x1, top, RcSpace.x1, RcSpace.x2),
      child: Text(
        text,
        style: RcType.caption.copyWith(
          color: palette.textTertiary,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.4,
        ),
      ),
    );
  }
}

class EmptyState extends StatelessWidget {
  const EmptyState({
    required this.icon,
    required this.title,
    required this.body,
    required this.actionLabel,
    required this.onAction,
    super.key,
  });

  final IconData icon;
  final String title;
  final String body;
  final String actionLabel;
  final VoidCallback onAction;

  @override
  Widget build(BuildContext context) {
    return _StateBlock(
      icon: icon,
      title: title,
      body: body,
      actionLabel: actionLabel,
      onAction: onAction,
    );
  }
}

class ErrorState extends StatelessWidget {
  const ErrorState({
    required this.icon,
    required this.title,
    required this.body,
    required this.actionLabel,
    required this.onAction,
    super.key,
  });

  final IconData icon;
  final String title;
  final String body;
  final String actionLabel;
  final VoidCallback onAction;

  @override
  Widget build(BuildContext context) {
    return _StateBlock(
      icon: icon,
      title: title,
      body: body,
      actionLabel: actionLabel,
      onAction: onAction,
    );
  }
}

class RestrictedState extends StatelessWidget {
  const RestrictedState({
    required this.icon,
    required this.title,
    required this.body,
    required this.actionLabel,
    required this.onAction,
    super.key,
  });

  final IconData icon;
  final String title;
  final String body;
  final String actionLabel;
  final VoidCallback onAction;

  @override
  Widget build(BuildContext context) {
    return _StateBlock(
      icon: icon,
      title: title,
      body: body,
      actionLabel: actionLabel,
      onAction: onAction,
    );
  }
}

class _StateBlock extends StatelessWidget {
  const _StateBlock({
    required this.icon,
    required this.title,
    required this.body,
    required this.actionLabel,
    required this.onAction,
  });

  final IconData icon;
  final String title;
  final String body;
  final String actionLabel;
  final VoidCallback onAction;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 320),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Icon(icon, size: 72, color: palette.textTertiary),
            const SizedBox(height: RcSpace.x4),
            Text(
              title,
              textAlign: TextAlign.center,
              style: RcType.titleM.copyWith(color: palette.textPrimary),
            ),
            const SizedBox(height: RcSpace.x2),
            Text(
              body,
              textAlign: TextAlign.center,
              style: RcType.body.copyWith(color: palette.textSecondary),
            ),
            const SizedBox(height: RcSpace.x4),
            SizedBox(
              height: 44,
              child: FilledButton(
                onPressed: onAction,
                style: FilledButton.styleFrom(
                  backgroundColor: palette.primary,
                  foregroundColor: palette.onPrimary,
                  padding: const EdgeInsets.symmetric(horizontal: RcSpace.x6),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(RcRadius.md),
                  ),
                ),
                child: Text(actionLabel, style: RcType.label),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
