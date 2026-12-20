import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/core/theme/app_theme.dart';
import 'package:redroid_mobile/core/theme/brand_theme.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';

void main() {
  test('v2 tokens match 02 §2', () {
    expect(RcPalette.light.bg, const Color(0xFFF5F6F8));
    expect(RcPalette.light.surface, const Color(0xFFFFFFFF));
    expect(RcPalette.light.surfaceMuted, const Color(0xFFEEF0F4));
    expect(RcPalette.light.border, const Color(0xFFE3E6EB));
    expect(RcPalette.light.textPrimary, const Color(0xFF0F172A));
    expect(RcPalette.light.textSecondary, const Color(0xFF526077));
    expect(RcPalette.light.textTertiary, const Color(0xFF687588));
    expect(RcPalette.light.primary, const Color(0xFF4F46E5));
    expect(RcPalette.light.success, const Color(0xFF16A34A));
    expect(RcPalette.light.successContainer, const Color(0xFFE7F6EC));
    expect(RcPalette.light.onSuccessContainer, const Color(0xFF15803D));
    expect(RcPalette.light.warning, const Color(0xFFD97706));
    expect(RcPalette.light.danger, const Color(0xFFDC2626));
    expect(RcPalette.light.onDangerContainer, const Color(0xFFB91C1C));
    expect(RcPalette.dark.bg, const Color(0xFF0B0D12));
    expect(RcPalette.dark.surface, const Color(0xFF14171F));
    expect(RcPalette.dark.textTertiary, const Color(0xFF8A93A5));
    expect(RcPalette.dark.success, const Color(0xFF34D399));
    expect(RcPalette.dark.danger, const Color(0xFFF87171));
    expect(RcPalette.streamCanvas, const Color(0xFF000000));
    expect(RcPalette.streamOverlay, const Color(0xB80E1016));
    expect(RcPalette.streamOnOverlay, const Color(0xFFF3F4F6));

    expect(RcSpace.x1, 4);
    expect(RcSpace.x2, 8);
    expect(RcSpace.x3, 12);
    expect(RcSpace.x4, 16);
    expect(RcSpace.x5, 20);
    expect(RcSpace.x6, 24);
    expect(RcSpace.x8, 32);
    expect(RcRadius.sm, 8);
    expect(RcRadius.md, 12);
    expect(RcRadius.lg, 16);
    expect(RcRadius.xl, 24);
    expect(RcRadius.pill, 999);
    expect(RcMotion.fast, const Duration(milliseconds: 120));
    expect(RcMotion.base, const Duration(milliseconds: 220));
    expect(RcMotion.slow, const Duration(milliseconds: 320));
    expect(RcMotion.autoHide, const Duration(seconds: 3));
    expect(RcMotion.standard, Curves.easeOutCubic);
    expect(RcType.display.fontSize, 28);
    expect(RcType.display.fontWeight, FontWeight.w700);
    expect(RcType.body.fontSize, 15);
    expect(RcType.mono.fontSize, 12);
  });

  test('body text on surface meets 4.5:1 in both brightnesses', () {
    for (final RcPalette palette in <RcPalette>[
      RcPalette.light,
      RcPalette.dark,
    ]) {
      expect(
        _contrast(palette.textPrimary, palette.bg),
        greaterThanOrEqualTo(4.5),
      );
      expect(
        _contrast(palette.textPrimary, palette.surface),
        greaterThanOrEqualTo(4.5),
      );
      expect(
        _contrast(palette.textSecondary, palette.surface),
        greaterThanOrEqualTo(4.5),
      );
      expect(
        _contrast(palette.textTertiary, palette.surface),
        greaterThanOrEqualTo(4.5),
      );
      expect(
        _contrast(palette.onDangerContainer, palette.dangerContainer),
        greaterThanOrEqualTo(4.5),
      );
      expect(
        _contrast(palette.onWarningContainer, palette.warningContainer),
        greaterThanOrEqualTo(4.5),
      );
    }
  });

  test(
    'brand theme uses the configured seed and dark primary from the scheme',
    () {
      const BrandTheme brand = BrandTheme(primary: Color(0xFF0D9488));
      final ThemeData light = brand.theme(Brightness.light);
      final ThemeData dark = brand.theme(Brightness.dark);
      final ColorScheme seeded = ColorScheme.fromSeed(
        seedColor: const Color(0xFF0D9488),
        brightness: Brightness.dark,
      );
      expect(light.colorScheme.primary, const Color(0xFF0D9488));
      expect(dark.colorScheme.primary, seeded.primary);
      expect(light.extension<RcPalette>()!.bg, RcPalette.light.bg);
      expect(dark.extension<RcPalette>()!.bg, RcPalette.dark.bg);
      expect(
        BrandTheme.fromConfig(<String, Object?>{
          'productName': 'Acme',
          'primaryColor': '#112233',
          'logoPngBase64': null,
        }).productName,
        'Acme',
      );
      expect(
        BrandTheme.fromConfig(<String, Object?>{
          'productName': 'Acme',
          'primaryColor': '#112233',
        }).primary,
        const Color(0xFF112233),
      );
      expect(BrandTheme.fromConfig(null).primary, BrandTheme.defaultPrimary);
    },
  );

  testWidgets('light and dark themes install the palette', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(theme: rcTheme(Brightness.light), home: const SizedBox()),
    );
    final BuildContext context = tester.element(find.byType(SizedBox));
    expect(Theme.of(context).useMaterial3, isTrue);
    expect(RcPalette.of(context).primary, const Color(0xFF4F46E5));
  });
}

double _contrast(Color foreground, Color background) {
  final double lighter = math.max(
    _luminance(foreground),
    _luminance(background),
  );
  final double darker = math.min(
    _luminance(foreground),
    _luminance(background),
  );
  return (lighter + 0.05) / (darker + 0.05);
}

double _luminance(Color color) {
  double channel(double value) {
    return value <= 0.04045
        ? value / 12.92
        : math.pow((value + 0.055) / 1.055, 2.4).toDouble();
  }

  return 0.2126 * channel(color.r) +
      0.7152 * channel(color.g) +
      0.0722 * channel(color.b);
}
