import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/features/stream/nav/nav_mode.dart';
import 'package:redroid_mobile/features/stream/nav_bar.dart';

class NavChrome extends StatefulWidget {
  const NavChrome({
    required this.mode,
    required this.landscape,
    this.onBack,
    this.onHome,
    this.onRecents,
    this.onKeyboard,
    this.onMore,
    super.key,
  });

  final NavMode mode;
  final bool landscape;
  final VoidCallback? onBack;
  final VoidCallback? onHome;
  final VoidCallback? onRecents;
  final VoidCallback? onKeyboard;
  final VoidCallback? onMore;

  @override
  State<NavChrome> createState() => _NavChromeState();
}

class _NavChromeState extends State<NavChrome> {
  Offset _ball = const Offset(16, 160);
  bool _open = false;
  bool _immersiveBar = false;
  double? _handleDownY;
  Offset? _ballDownAt;

  @override
  Widget build(BuildContext context) {
    return switch (widget.mode) {
      NavMode.bar || NavMode.side => StreamNavBar(
        landscape: widget.mode == NavMode.side || widget.landscape,
        onBack: widget.onBack,
        onHome: widget.onHome,
        onRecents: widget.onRecents,
        onKeyboard: widget.onKeyboard,
        onMore: widget.onMore,
      ),
      NavMode.ball => _ballChrome(),
      NavMode.immersive => _immersiveChrome(),
    };
  }

  Widget _ballChrome() {
    return Positioned(
      left: _ball.dx,
      top: _ball.dy,
      child: Listener(
        key: const Key('nav-ball'),
        behavior: HitTestBehavior.opaque,
        onPointerDown: (PointerDownEvent event) {
          _ballDownAt = event.position;
        },
        onPointerMove: (PointerMoveEvent event) {
          setState(() {
            _ball = Offset(
              _ball.dx + event.delta.dx,
              _ball.dy + event.delta.dy,
            );
          });
        },
        onPointerUp: (PointerUpEvent event) {
          final Size size = MediaQuery.sizeOf(context);
          // Not event.delta (the last move only, ~0 on up): a drag that
          // ends still would otherwise toggle the bar as well.
          final Offset? downAt = _ballDownAt;
          _ballDownAt = null;
          final bool tap =
              downAt != null && (event.position - downAt).distance < 8;
          setState(() {
            _ball = Offset(
              _ball.dx < size.width / 2 ? 8 : size.width - 60,
              _ball.dy,
            );
            if (tap) _open = !_open;
          });
        },
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            if (_open)
              StreamNavBar(
                inline: true,
                landscape: true,
                onBack: widget.onBack,
                onHome: widget.onHome,
                onRecents: widget.onRecents,
                onKeyboard: widget.onKeyboard,
                onMore: widget.onMore,
              ),
            const SizedBox(
              width: 52,
              height: 52,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: Colors.black54,
                  shape: BoxShape.circle,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _immersiveChrome() {
    return Positioned(
      left: 0,
      right: 0,
      bottom: 8,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          if (_immersiveBar)
            StreamNavBar(
              inline: true,
              landscape: false,
              onBack: widget.onBack,
              onHome: widget.onHome,
              onRecents: widget.onRecents,
              onKeyboard: widget.onKeyboard,
              onMore: widget.onMore,
            ),
          Center(
            child: Listener(
              key: const Key('nav-handle'),
              behavior: HitTestBehavior.opaque,
              onPointerDown: (PointerDownEvent event) {
                _handleDownY = event.position.dy;
              },
              // PointerUpEvent.delta is the move since the last move event
              // (normally zero), so compare with where the finger went down.
              onPointerUp: (PointerUpEvent event) {
                final double? downY = _handleDownY;
                _handleDownY = null;
                if (downY == null || event.position.dy - downY > -8) return;
                setState(() => _immersiveBar = true);
              },
              child: const SizedBox(
                width: 64,
                height: 16,
                child: Center(
                  child: SizedBox(
                    width: 64,
                    height: 4,
                    child: DecoratedBox(
                      decoration: BoxDecoration(color: RcColors.muted),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
