import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

enum _Target { navBar, tools, statusZone }

/// First-run guide (02 §5.10): three bubbles, one at a time, each next to
/// what it explains: the nav bar, the tools button at its right end, and
/// the top hot zone. "Skip" or the last "Got it" finishes.
class ControlCoach extends StatefulWidget {
  const ControlCoach({required this.onFinished, super.key});

  final VoidCallback onFinished;

  @override
  State<ControlCoach> createState() => _ControlCoachState();
}

class _ControlCoachState extends State<ControlCoach> {
  static const List<_Target> _steps = <_Target>[
    _Target.navBar,
    _Target.tools,
    _Target.statusZone,
  ];
  int _index = 0;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final EdgeInsets safe = MediaQuery.paddingOf(context);
    final _Target target = _steps[_index];
    final bool last = _index == _steps.length - 1;
    final String text = switch (target) {
      _Target.navBar => l10n.coachNav,
      _Target.tools => l10n.coachTools,
      _Target.statusZone => l10n.coachStatus,
    };
    final Widget bubble = _Bubble(
      key: ValueKey<_Target>(target),
      text: text,
      step: l10n.coachStep(_index + 1, _steps.length),
      arrowUp: target == _Target.statusZone,
      arrowAlignment: target == _Target.tools ? 0.86 : 0,
      skip: last ? null : l10n.coachSkip,
      next: last ? l10n.coachDone : l10n.coachNext,
      onSkip: widget.onFinished,
      onNext: () {
        if (last) {
          widget.onFinished();
          return;
        }
        setState(() => _index += 1);
      },
    );
    // Bottom bar is 52 pt, 8 pt above the safe area (nav_bar.dart).
    final double aboveBar = safe.bottom + RcSpace.x2 + 52 + RcSpace.x2;
    return ColoredBox(
      key: const Key('control-coach'),
      color: RcPalette.coachScrim,
      child: Stack(
        children: <Widget>[
          Positioned(
            left: RcSpace.x4,
            right: RcSpace.x4,
            top: target == _Target.statusZone
                ? safe.top + 24 + RcSpace.x2
                : null,
            bottom: target == _Target.statusZone ? null : aboveBar,
            child: AnimatedSwitcher(duration: RcMotion.base, child: bubble),
          ),
        ],
      ),
    );
  }
}

class _Bubble extends StatelessWidget {
  const _Bubble({
    required this.text,
    required this.step,
    required this.arrowUp,
    required this.arrowAlignment,
    required this.next,
    required this.onNext,
    required this.onSkip,
    this.skip,
    super.key,
  });

  final String text;
  final String step;
  final bool arrowUp;
  final double arrowAlignment;
  final String? skip;
  final String next;
  final VoidCallback onNext;
  final VoidCallback onSkip;

  @override
  Widget build(BuildContext context) {
    final Widget arrow = Align(
      alignment: Alignment(arrowAlignment, 0),
      child: CustomPaint(
        size: const Size(18, 9),
        painter: _ArrowPainter(up: arrowUp),
      ),
    );
    final Widget card = Container(
      padding: const EdgeInsets.fromLTRB(
        RcSpace.x4,
        RcSpace.x4,
        RcSpace.x2,
        RcSpace.x2,
      ),
      decoration: BoxDecoration(
        color: RcPalette.coachSurface,
        borderRadius: BorderRadius.circular(RcRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Text(text, style: RcType.titleM.copyWith(color: RcPalette.coachInk)),
          const SizedBox(height: RcSpace.x1),
          Row(
            children: <Widget>[
              Text(
                step,
                style: RcType.caption.copyWith(color: RcPalette.coachMuted),
              ),
              const Spacer(),
              if (skip != null)
                TextButton(
                  key: const Key('coach-skip'),
                  onPressed: onSkip,
                  style: TextButton.styleFrom(
                    foregroundColor: RcPalette.coachMuted,
                    minimumSize: const Size(44, 44),
                  ),
                  child: Text(skip!),
                ),
              TextButton(
                key: const Key('coach-next'),
                onPressed: onNext,
                style: TextButton.styleFrom(
                  foregroundColor: RcColors.primary,
                  minimumSize: const Size(44, 44),
                ),
                child: Text(
                  next,
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
        ],
      ),
    );
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: arrowUp ? <Widget>[arrow, card] : <Widget>[card, arrow],
    );
  }
}

class _ArrowPainter extends CustomPainter {
  _ArrowPainter({required this.up});

  final bool up;

  @override
  void paint(Canvas canvas, Size size) {
    final Path path = up
        ? (Path()
            ..moveTo(0, size.height)
            ..lineTo(size.width / 2, 0)
            ..lineTo(size.width, size.height))
        : (Path()
            ..moveTo(0, 0)
            ..lineTo(size.width / 2, size.height)
            ..lineTo(size.width, 0));
    canvas.drawPath(path..close(), Paint()..color = RcPalette.coachSurface);
  }

  @override
  bool shouldRepaint(_ArrowPainter oldDelegate) => oldDelegate.up != up;
}
