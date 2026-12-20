import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';

class BrandTheme {
  const BrandTheme({
    this.productName = defaultProductName,
    this.primary = defaultPrimary,
    this.logoPngBase64,
    this.privacyPolicyUrl,
    this.termsUrl,
    this.supportContact,
  });

  static const String defaultProductName = 'Redroid Cloud';
  static const Color defaultPrimary = Color(0xFF4F46E5);
  static const BrandTheme fallback = BrandTheme();

  final String productName;
  final Color primary;
  final String? logoPngBase64;
  final String? privacyPolicyUrl;
  final String? termsUrl;
  final String? supportContact;

  factory BrandTheme.fromConfig(Map<String, Object?>? branding) {
    if (branding == null) return fallback;
    return BrandTheme(
      productName: _name(branding['productName']),
      primary: _color(branding['primaryColor']) ?? defaultPrimary,
      logoPngBase64: _nullable(branding['logoPngBase64']),
      privacyPolicyUrl: _nullable(branding['privacyPolicyUrl']),
      termsUrl: _nullable(branding['termsUrl']),
      supportContact: _nullable(branding['supportContact']),
    );
  }

  ThemeData theme(Brightness brightness) {
    final bool dark = brightness == Brightness.dark;
    final ColorScheme seeded = ColorScheme.fromSeed(
      seedColor: primary,
      brightness: brightness,
    );
    final RcPalette base = dark ? RcPalette.dark : RcPalette.light;
    final RcPalette palette = base.copyWith(
      primary: dark ? seeded.primary : primary,
      primaryContainer: seeded.primaryContainer,
      onPrimary: seeded.onPrimary,
    );
    final ColorScheme scheme = seeded.copyWith(
      primary: palette.primary,
      onPrimary: palette.onPrimary,
      primaryContainer: palette.primaryContainer,
      surface: palette.surface,
      error: palette.danger,
    );
    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: palette.bg,
      extensions: [palette],
      textTheme: const TextTheme(
        titleLarge: RcType.titleL,
        titleMedium: RcType.titleM,
        bodyLarge: RcType.body,
        bodyMedium: RcType.body,
        bodySmall: RcType.caption,
        labelMedium: RcType.label,
      ),
    );
  }

  static String _name(Object? value) {
    if (value is String && value.trim().isNotEmpty) return value.trim();
    return defaultProductName;
  }

  static String? _nullable(Object? value) {
    if (value is String && value.isNotEmpty) return value;
    return null;
  }

  static Color? _color(Object? value) {
    if (value is! String) return null;
    final RegExp hex = RegExp(r'^#[0-9A-Fa-f]{6}$');
    if (!hex.hasMatch(value)) return null;
    final int rgb = int.parse(value.substring(1), radix: 16);
    return Color(0xFF000000 | rgb);
  }
}
