import 'package:flutter/material.dart';

/// v2 palette. Stream colors are the same in both brightnesses.
class RcPalette extends ThemeExtension<RcPalette> {
  const RcPalette({
    required this.bg,
    required this.surface,
    required this.surfaceMuted,
    required this.border,
    required this.textPrimary,
    required this.textSecondary,
    required this.textTertiary,
    required this.primary,
    required this.primaryContainer,
    required this.onPrimary,
    required this.onPrimaryContainer,
    required this.success,
    required this.successContainer,
    required this.onSuccessContainer,
    required this.warning,
    required this.warningContainer,
    required this.onWarningContainer,
    required this.danger,
    required this.dangerContainer,
    required this.onDangerContainer,
    required this.neutralDot,
  });

  final Color bg;
  final Color surface;
  final Color surfaceMuted;
  final Color border;
  final Color textPrimary;
  final Color textSecondary;
  final Color textTertiary;
  final Color primary;
  final Color primaryContainer;
  final Color onPrimary;
  final Color onPrimaryContainer;
  final Color success;
  final Color successContainer;
  final Color onSuccessContainer;
  final Color warning;
  final Color warningContainer;
  final Color onWarningContainer;
  final Color danger;
  final Color dangerContainer;
  final Color onDangerContainer;
  final Color neutralDot;

  static const Color streamCanvas = Color(0xFF000000);

  /// rgba(14, 16, 22, 0.72). 0.72 * 255 rounds to 184 (0xB8).
  static const Color streamOverlay = Color(0xB80E1016);
  static const Color streamOnOverlay = Color(0xFFF3F4F6);

  /// First-run guide on the control page: a light bubble over a dim scrim,
  /// readable on any video frame.
  static const Color coachScrim = Color(0x8C000000);
  static const Color coachSurface = Color(0xFFFFFFFF);
  static const Color coachInk = Color(0xFF0F172A);
  static const Color coachMuted = Color(0xFF526077);

  /// Screenshot flash over the control page (02 §5.10).
  static const Color screenshotFlash = Color(0xFFFFFFFF);

  /// Watermark over the cloud phone's screen, which may be white or black:
  /// a light fill (white 22 %) over a dark outline (black 16 %), so one of
  /// the two always reads against the picture.
  static const Color watermarkFill = Color(0x38FFFFFF);
  static const Color watermarkOutline = Color(0x29000000);

  /// Badge / tile fill on streamOverlay (white at 12 %).
  static const Color streamChip = Color(0x1FFFFFFF);

  /// 40 % black over a blurred thumbnail (device detail header, 02 §5.8).
  static const Color imageScrim = Color(0x66000000);

  /// Grid tile caption gradient, transparent to 70 % black.
  static const Color captionScrimTop = Color(0x00000000);
  static const Color captionScrimBottom = Color(0xB3000000);

  static const RcPalette light = RcPalette(
    bg: Color(0xFFF5F6F8),
    surface: Color(0xFFFFFFFF),
    surfaceMuted: Color(0xFFEEF0F4),
    border: Color(0xFFE3E6EB),
    textPrimary: Color(0xFF0F172A),
    textSecondary: Color(0xFF526077),
    textTertiary: Color(0xFF687588),
    primary: Color(0xFF4F46E5),
    primaryContainer: Color(0xFFE0E7FF),
    onPrimary: Color(0xFFFFFFFF),
    onPrimaryContainer: Color(0xFF3730A3),
    success: Color(0xFF16A34A),
    successContainer: Color(0xFFE7F6EC),
    onSuccessContainer: Color(0xFF15803D),
    warning: Color(0xFFD97706),
    warningContainer: Color(0xFFFDF3E3),
    onWarningContainer: Color(0xFFB45309),
    danger: Color(0xFFDC2626),
    dangerContainer: Color(0xFFFDECEC),
    onDangerContainer: Color(0xFFB91C1C),
    neutralDot: Color(0xFFA0A9B8),
  );

  static const RcPalette dark = RcPalette(
    bg: Color(0xFF0B0D12),
    surface: Color(0xFF14171F),
    surfaceMuted: Color(0xFF1C2029),
    border: Color(0xFF272C37),
    textPrimary: Color(0xFFE7E9EF),
    textSecondary: Color(0xFFA2AABA),
    textTertiary: Color(0xFF8A93A5),
    primary: Color(0xFF4F46E5),
    primaryContainer: Color(0xFF312E81),
    onPrimary: Color(0xFFFFFFFF),
    onPrimaryContainer: Color(0xFFC7CBFF),
    success: Color(0xFF34D399),
    successContainer: Color(0xFF0F2A1E),
    onSuccessContainer: Color(0xFF6EE7B7),
    warning: Color(0xFFFBBF24),
    warningContainer: Color(0xFF2E2410),
    onWarningContainer: Color(0xFFFCD34D),
    danger: Color(0xFFF87171),
    dangerContainer: Color(0xFF301416),
    onDangerContainer: Color(0xFFFCA5A5),
    neutralDot: Color(0xFF5B6373),
  );

  static RcPalette of(BuildContext context) {
    final RcPalette? found = Theme.of(context).extension<RcPalette>();
    if (found == null) {
      throw StateError('RcPalette missing from theme');
    }
    return found;
  }

  @override
  RcPalette copyWith({
    Color? bg,
    Color? surface,
    Color? surfaceMuted,
    Color? border,
    Color? textPrimary,
    Color? textSecondary,
    Color? textTertiary,
    Color? primary,
    Color? primaryContainer,
    Color? onPrimary,
    Color? onPrimaryContainer,
    Color? success,
    Color? successContainer,
    Color? onSuccessContainer,
    Color? warning,
    Color? warningContainer,
    Color? onWarningContainer,
    Color? danger,
    Color? dangerContainer,
    Color? onDangerContainer,
    Color? neutralDot,
  }) {
    return RcPalette(
      bg: bg ?? this.bg,
      surface: surface ?? this.surface,
      surfaceMuted: surfaceMuted ?? this.surfaceMuted,
      border: border ?? this.border,
      textPrimary: textPrimary ?? this.textPrimary,
      textSecondary: textSecondary ?? this.textSecondary,
      textTertiary: textTertiary ?? this.textTertiary,
      primary: primary ?? this.primary,
      primaryContainer: primaryContainer ?? this.primaryContainer,
      onPrimary: onPrimary ?? this.onPrimary,
      onPrimaryContainer: onPrimaryContainer ?? this.onPrimaryContainer,
      success: success ?? this.success,
      successContainer: successContainer ?? this.successContainer,
      onSuccessContainer: onSuccessContainer ?? this.onSuccessContainer,
      warning: warning ?? this.warning,
      warningContainer: warningContainer ?? this.warningContainer,
      onWarningContainer: onWarningContainer ?? this.onWarningContainer,
      danger: danger ?? this.danger,
      dangerContainer: dangerContainer ?? this.dangerContainer,
      onDangerContainer: onDangerContainer ?? this.onDangerContainer,
      neutralDot: neutralDot ?? this.neutralDot,
    );
  }

  @override
  RcPalette lerp(ThemeExtension<RcPalette>? other, double t) {
    if (other is! RcPalette) return this;
    return RcPalette(
      bg: Color.lerp(bg, other.bg, t) ?? bg,
      surface: Color.lerp(surface, other.surface, t) ?? surface,
      surfaceMuted:
          Color.lerp(surfaceMuted, other.surfaceMuted, t) ?? surfaceMuted,
      border: Color.lerp(border, other.border, t) ?? border,
      textPrimary: Color.lerp(textPrimary, other.textPrimary, t) ?? textPrimary,
      textSecondary:
          Color.lerp(textSecondary, other.textSecondary, t) ?? textSecondary,
      textTertiary:
          Color.lerp(textTertiary, other.textTertiary, t) ?? textTertiary,
      primary: Color.lerp(primary, other.primary, t) ?? primary,
      primaryContainer:
          Color.lerp(primaryContainer, other.primaryContainer, t) ??
          primaryContainer,
      onPrimary: Color.lerp(onPrimary, other.onPrimary, t) ?? onPrimary,
      onPrimaryContainer:
          Color.lerp(onPrimaryContainer, other.onPrimaryContainer, t) ??
          onPrimaryContainer,
      success: Color.lerp(success, other.success, t) ?? success,
      successContainer:
          Color.lerp(successContainer, other.successContainer, t) ??
          successContainer,
      onSuccessContainer:
          Color.lerp(onSuccessContainer, other.onSuccessContainer, t) ??
          onSuccessContainer,
      warning: Color.lerp(warning, other.warning, t) ?? warning,
      warningContainer:
          Color.lerp(warningContainer, other.warningContainer, t) ??
          warningContainer,
      onWarningContainer:
          Color.lerp(onWarningContainer, other.onWarningContainer, t) ??
          onWarningContainer,
      danger: Color.lerp(danger, other.danger, t) ?? danger,
      dangerContainer:
          Color.lerp(dangerContainer, other.dangerContainer, t) ??
          dangerContainer,
      onDangerContainer:
          Color.lerp(onDangerContainer, other.onDangerContainer, t) ??
          onDangerContainer,
      neutralDot: Color.lerp(neutralDot, other.neutralDot, t) ?? neutralDot,
    );
  }
}

/// Light-palette names kept for screens that have not moved to [RcPalette.of].
abstract final class RcColors {
  static const Color primary = Color(0xFF4F46E5);
  static const Color onPrimary = RcPalette.streamOnOverlay;
  static const Color surfaceLight = Color(0xFFFFFFFF);
  static const Color surfaceDark = Color(0xFF14171F);
  static const Color canvasStream = RcPalette.streamCanvas;
  static const Color muted = Color(0xFF526077);
  static const Color border = Color(0xFFE3E6EB);
  static const Color success = Color(0xFF16A34A);
  static const Color warning = Color(0xFFD97706);
  static const Color danger = Color(0xFFDC2626);
  static const Color overlay = RcPalette.streamOverlay;
}

abstract final class RcSpace {
  static const double x1 = 4;
  static const double x2 = 8;
  static const double x3 = 12;
  static const double x4 = 16;
  static const double x5 = 20;
  static const double x6 = 24;
  static const double x8 = 32;

  static const double xs = x1;
  static const double sm = x2;
  static const double md = x3;
  static const double lg = x4;
  static const double xl = x6;
  static const double xxl = x8;
}

abstract final class RcRadius {
  static const double sm = 8;
  static const double md = 12;
  static const double lg = 16;
  static const double xl = 24;
  static const double pill = 999;
}

abstract final class RcElevation {
  static const List<BoxShadow> lightCard = <BoxShadow>[
    BoxShadow(color: Color(0x0D101828), offset: Offset(0, 1), blurRadius: 2),
  ];
  static const List<BoxShadow> darkCard = <BoxShadow>[];
}

abstract final class RcMotion {
  static const Duration fast = Duration(milliseconds: 120);
  static const Duration base = Duration(milliseconds: 220);
  static const Duration slow = Duration(milliseconds: 320);
  static const Duration autoHide = Duration(seconds: 3);
  static const Curve standard = Curves.easeOutCubic;
  static const Cubic emphasized = Cubic(0.2, 0.0, 0.0, 1.0);
  static const Curve curve = standard;
}

abstract final class RcType {
  static const TextStyle display = TextStyle(
    fontSize: 28,
    height: 34 / 28,
    fontWeight: FontWeight.w700,
  );
  static const TextStyle titleL = TextStyle(
    fontSize: 22,
    height: 28 / 22,
    fontWeight: FontWeight.w600,
  );
  static const TextStyle titleM = TextStyle(
    fontSize: 17,
    height: 24 / 17,
    fontWeight: FontWeight.w600,
  );
  static const TextStyle body = TextStyle(
    fontSize: 15,
    height: 22 / 15,
    fontWeight: FontWeight.w400,
  );
  static const TextStyle label = TextStyle(
    fontSize: 13,
    height: 18 / 13,
    fontWeight: FontWeight.w500,
  );
  static const TextStyle caption = TextStyle(
    fontSize: 12,
    height: 16 / 12,
    fontWeight: FontWeight.w400,
  );
  static const TextStyle mono = TextStyle(
    fontSize: 12,
    height: 16 / 12,
    fontWeight: FontWeight.w400,
    fontFamily: 'RobotoMono',
    fontFamilyFallback: <String>['SF Mono', 'Menlo', 'monospace'],
  );
}
