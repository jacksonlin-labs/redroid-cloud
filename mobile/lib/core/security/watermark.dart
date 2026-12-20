import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

class WatermarkLayer extends StatelessWidget {
  const WatermarkLayer({required this.label, super.key});

  final String label;

  @override
  Widget build(BuildContext context) {
    return IgnorePointer(
      child: CustomPaint(
        painter: WatermarkPainter(label),
        child: const SizedBox.expand(),
      ),
    );
  }
}

class WatermarkPainter extends CustomPainter {
  const WatermarkPainter(this.label);

  final String label;

  /// White alone vanished on white screens (a settings page, a browser),
  /// so each label is an outline in dark and a fill in light.
  @override
  void paint(Canvas canvas, Size size) {
    TextPainter layer(Paint foreground) => TextPainter(
      text: TextSpan(
        text: label,
        style: TextStyle(
          fontSize: 14,
          fontWeight: FontWeight.w600,
          foreground: foreground,
        ),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    final TextPainter outline = layer(
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2
        ..color = RcPalette.watermarkOutline,
    );
    final TextPainter fill = layer(Paint()..color = RcPalette.watermarkFill);
    canvas.save();
    canvas.translate(size.width / 2, size.height / 2);
    canvas.rotate(-30 * math.pi / 180);
    for (double y = -size.height; y < size.height; y += 80) {
      for (double x = -size.width; x < size.width; x += 200) {
        outline.paint(canvas, Offset(x, y));
        fill.paint(canvas, Offset(x, y));
      }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(WatermarkPainter oldDelegate) =>
      oldDelegate.label != label;
}

class LiveWatermark extends StatefulWidget {
  const LiveWatermark({required this.username, super.key});

  final String username;

  @override
  State<LiveWatermark> createState() => _LiveWatermarkState();
}

class _LiveWatermarkState extends State<LiveWatermark> {
  late DateTime _now;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _now = DateTime.now();
    _timer = Timer.periodic(const Duration(minutes: 1), (Timer timer) {
      if (!mounted) return;
      setState(() => _now = DateTime.now());
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final String stamp =
        '${_now.year.toString().padLeft(4, '0')}-'
        '${_now.month.toString().padLeft(2, '0')}-'
        '${_now.day.toString().padLeft(2, '0')} '
        '${_now.hour.toString().padLeft(2, '0')}:'
        '${_now.minute.toString().padLeft(2, '0')}';
    return WatermarkLayer(label: '${widget.username} · $stamp');
  }
}

class CaptureShield extends StatelessWidget {
  const CaptureShield({required this.message, super.key});

  final String message;

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      color: Colors.black,
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            const Icon(Icons.lock_outline, color: Colors.white, size: 32),
            const SizedBox(height: 12),
            Text(message, style: const TextStyle(color: Colors.white)),
          ],
        ),
      ),
    );
  }
}
