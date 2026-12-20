import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/security/watermark.dart';

/// Renders the watermark over [background] and counts pixels that differ
/// from it by more than [threshold] in any channel.
Future<int> _visiblePixels(
  WidgetTester tester,
  Color background, {
  int threshold = 12,
}) async {
  final GlobalKey key = GlobalKey();
  await tester.pumpWidget(
    Directionality(
      textDirection: TextDirection.ltr,
      child: Center(
        child: RepaintBoundary(
          key: key,
          child: SizedBox(
            width: 300,
            height: 300,
            child: ColoredBox(
              color: background,
              child: const WatermarkLayer(label: 'admin · 2026-09-28 20:30'),
            ),
          ),
        ),
      ),
    ),
  );
  late int count;
  await tester.runAsync(() async {
    final RenderRepaintBoundary boundary =
        key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final ui.Image image = await boundary.toImage();
    final ByteData data = (await image.toByteData())!;
    final int r = (background.r * 255).round();
    final int g = (background.g * 255).round();
    final int b = (background.b * 255).round();
    count = 0;
    for (int i = 0; i < data.lengthInBytes; i += 4) {
      if ((data.getUint8(i) - r).abs() > threshold ||
          (data.getUint8(i + 1) - g).abs() > threshold ||
          (data.getUint8(i + 2) - b).abs() > threshold) {
        count += 1;
      }
    }
  });
  return count;
}

void main() {
  // On the Pixel the white-only watermark was invisible on white screens.
  testWidgets('the watermark shows on a white screen and on a black one', (
    WidgetTester tester,
  ) async {
    expect(
      await _visiblePixels(tester, const Color(0xFFFFFFFF)),
      greaterThan(200),
    );
    expect(
      await _visiblePixels(tester, const Color(0xFF000000)),
      greaterThan(200),
    );
  });
}
