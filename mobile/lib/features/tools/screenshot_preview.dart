import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

/// 02 §5.10 screenshot: a 120 ms white flash over the page, then the shot as
/// a thumbnail in the bottom-right corner for 3 s. Tapping it shares; a
/// swipe sends it away. Returns once the preview is gone.
Future<void> showScreenshotPreview(
  BuildContext context,
  Uint8List bytes, {
  required Future<void> Function() onShare,
  required String shareLabel,
  Duration visibleFor = RcMotion.autoHide,
}) {
  final OverlayState overlay = Overlay.of(context);
  final Completer<void> gone = Completer<void>();
  late final OverlayEntry entry;
  void remove() {
    if (gone.isCompleted) return;
    entry.remove();
    gone.complete();
  }

  entry = OverlayEntry(
    builder: (BuildContext context) => ScreenshotPreview(
      bytes: bytes,
      visibleFor: visibleFor,
      shareLabel: shareLabel,
      onShare: () {
        remove();
        unawaited(onShare());
      },
      onDismissed: remove,
    ),
  );
  overlay.insert(entry);
  return gone.future;
}

class ScreenshotPreview extends StatefulWidget {
  const ScreenshotPreview({
    required this.bytes,
    required this.visibleFor,
    required this.shareLabel,
    required this.onShare,
    required this.onDismissed,
    super.key,
  });

  final Uint8List bytes;
  final Duration visibleFor;
  final String shareLabel;
  final VoidCallback onShare;
  final VoidCallback onDismissed;

  @override
  State<ScreenshotPreview> createState() => _ScreenshotPreviewState();
}

class _ScreenshotPreviewState extends State<ScreenshotPreview>
    with TickerProviderStateMixin {
  static const Duration _flash = Duration(milliseconds: 120);

  late final AnimationController _flashController = AnimationController(
    vsync: this,
    duration: _flash,
  )..forward();
  late final AnimationController _slide = AnimationController(
    vsync: this,
    duration: RcMotion.base,
  )..forward();
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _timer = Timer(widget.visibleFor, () async {
      if (!mounted) return;
      await _slide.reverse();
      widget.onDismissed();
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _flashController.dispose();
    _slide.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final EdgeInsets safe = MediaQuery.paddingOf(context);
    return Stack(
      children: <Widget>[
        IgnorePointer(
          child: FadeTransition(
            opacity: ReverseAnimation(_flashController),
            child: const ColoredBox(
              key: Key('screenshot-flash'),
              color: RcPalette.screenshotFlash,
              child: SizedBox.expand(),
            ),
          ),
        ),
        Positioned(
          right: RcSpace.x4,
          bottom: safe.bottom + 88,
          child: SlideTransition(
            position:
                Tween<Offset>(
                  begin: const Offset(1.4, 0),
                  end: Offset.zero,
                ).animate(
                  CurvedAnimation(parent: _slide, curve: RcMotion.standard),
                ),
            child: Dismissible(
              key: const Key('screenshot-preview'),
              direction: DismissDirection.horizontal,
              onDismissed: (_) {
                _timer?.cancel();
                widget.onDismissed();
              },
              child: Semantics(
                button: true,
                label: widget.shareLabel,
                child: GestureDetector(
                  onTap: () {
                    _timer?.cancel();
                    widget.onShare();
                  },
                  child: Container(
                    width: 88,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(RcRadius.md),
                      border: Border.all(
                        color: RcPalette.streamOnOverlay,
                        width: 2,
                      ),
                      boxShadow: const <BoxShadow>[
                        BoxShadow(
                          color: RcPalette.coachScrim,
                          blurRadius: 16,
                          offset: Offset(0, 4),
                        ),
                      ],
                    ),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(RcRadius.md - 2),
                      child: Image.memory(
                        widget.bytes,
                        fit: BoxFit.cover,
                        gaplessPlayback: true,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}
