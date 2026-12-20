import 'dart:math';

import 'package:flutter/widgets.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

/// Contain-fit rectangle of a video inside a view. Black bars sit outside it.
Rect contentRect({required Size view, required Size video}) {
  if (view.isEmpty || video.isEmpty || video.width <= 0 || video.height <= 0) {
    return Rect.zero;
  }
  final double scale = min(
    view.width / video.width,
    view.height / video.height,
  );
  final double width = video.width * scale;
  final double height = video.height * scale;
  final double left = (view.width - width) / 2;
  final double top = (view.height - height) / 2;
  return Rect.fromLTWH(left, top, width, height);
}

class VideoSurface extends StatelessWidget {
  const VideoSurface({
    required this.video,
    required this.videoSize,
    required this.onRect,
    super.key,
  });

  final Widget video;
  final Size videoSize;
  final ValueChanged<Rect> onRect;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (BuildContext context, BoxConstraints constraints) {
        final Size view = Size(constraints.maxWidth, constraints.maxHeight);
        final Rect rect = contentRect(view: view, video: videoSize);
        WidgetsBinding.instance.addPostFrameCallback((_) {
          onRect(rect);
        });
        return ColoredBox(
          color: RcPalette.streamCanvas,
          child: Stack(
            fit: StackFit.expand,
            children: <Widget>[
              video,
              Positioned.fromRect(
                rect: rect,
                child: const SizedBox.expand(key: Key('video-content-rect')),
              ),
            ],
          ),
        );
      },
    );
  }
}
