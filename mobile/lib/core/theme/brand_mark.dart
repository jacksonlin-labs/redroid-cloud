import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';
import 'package:redroid_mobile/core/theme/brand_lockup.dart';
import 'package:redroid_mobile/core/theme/brand_theme.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// The branded product name, or the App's own name before any branding.
String brandProductName(WidgetRef ref, AppLocalizations l10n) {
  final MobileConfig? config = ref.watch(mobileConfigProvider).asData?.value;
  if (config?.branding == null) return l10n.appTitle;
  return BrandTheme.fromConfig(config?.branding).productName;
}

/// The product mark: the branded logo when the platform sends one, otherwise
/// a primary rounded square with the cloud-and-phone glyph.
class BrandMark extends ConsumerWidget {
  const BrandMark({this.size = 64, super.key});

  final double size;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final MobileConfig? config = ref.watch(mobileConfigProvider).asData?.value;
    final BrandTheme brand = BrandTheme.fromConfig(config?.branding);
    final Uint8List? logo = decodeBrandLogo(brand.logoPngBase64);
    final BorderRadius radius = BorderRadius.circular(size * 0.28);
    if (logo != null) {
      return ClipRRect(
        borderRadius: radius,
        child: Image.memory(
          logo,
          key: const Key('brand-logo'),
          width: size,
          height: size,
          gaplessPlayback: true,
        ),
      );
    }
    final RcPalette palette = RcPalette.of(context);
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: palette.primary, borderRadius: radius),
      alignment: Alignment.center,
      child: CustomPaint(
        size: Size.square(size * 0.56),
        painter: _GlyphPainter(palette.onPrimary),
      ),
    );
  }
}

class _GlyphPainter extends CustomPainter {
  _GlyphPainter(this.color);

  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final double k = size.width / 24;
    canvas.scale(k);
    final Paint stroke = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.9
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    final Path cloud = Path()
      ..moveTo(7.5, 18.5)
      ..arcToPoint(const Offset(6.9, 9.54), radius: const Radius.circular(4.5))
      ..arcToPoint(const Offset(18.4, 9), radius: const Radius.circular(6))
      ..arcToPoint(const Offset(17.5, 16.9), radius: const Radius.circular(4));
    canvas.drawPath(cloud, stroke);
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        const Rect.fromLTWH(10, 12, 5, 9),
        const Radius.circular(1.2),
      ),
      stroke,
    );
  }

  @override
  bool shouldRepaint(_GlyphPainter oldDelegate) => oldDelegate.color != color;
}
