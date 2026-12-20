import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/theme/brand_mark.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// 02 §5.1: brand, one sentence, an illustration; scan (primary) and manual
/// add (secondary), both disabled until the terms are accepted.
class WelcomePage extends ConsumerStatefulWidget {
  const WelcomePage({super.key});

  @override
  ConsumerState<WelcomePage> createState() => _WelcomePageState();
}

class _WelcomePageState extends ConsumerState<WelcomePage> {
  bool _agreed = false;
  late final TapGestureRecognizer _terms = TapGestureRecognizer()
    ..onTap = () => context.push('/legal/terms');
  late final TapGestureRecognizer _privacy = TapGestureRecognizer()
    ..onTap = () => context.push('/legal/privacy');

  @override
  void dispose() {
    _terms.dispose();
    _privacy.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final TextStyle consent = RcType.caption.copyWith(
      color: palette.textSecondary,
      fontSize: 13,
    );
    // Book-title brackets are Chinese punctuation only.
    final bool zh = Localizations.localeOf(context).languageCode == 'zh';
    String title(String name) => zh ? '《$name》' : ' $name ';
    final TextStyle link = consent.copyWith(
      color: palette.primary,
      fontWeight: FontWeight.w600,
    );
    return Scaffold(
      backgroundColor: palette.bg,
      body: SafeArea(
        child: LayoutBuilder(
          builder: (BuildContext context, BoxConstraints constraints) {
            return SingleChildScrollView(
              child: ConstrainedBox(
                constraints: BoxConstraints(minHeight: constraints.maxHeight),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(
                    RcSpace.x6,
                    RcSpace.x8,
                    RcSpace.x6,
                    RcSpace.x4,
                  ),
                  child: Column(
                    children: <Widget>[
                      const SizedBox(height: RcSpace.x8),
                      const BrandMark(size: 64),
                      const SizedBox(height: RcSpace.x5),
                      _ProductName(
                        style: RcType.display.copyWith(
                          color: palette.textPrimary,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.4,
                        ),
                      ),
                      const SizedBox(height: RcSpace.x2),
                      Text(
                        l10n.welcomeBody,
                        textAlign: TextAlign.center,
                        style: RcType.body.copyWith(
                          color: palette.textSecondary,
                        ),
                      ),
                      const SizedBox(height: RcSpace.x8),
                      const WelcomeIllustration(),
                      const SizedBox(height: RcSpace.x8),
                      RcPrimaryButton(
                        key: const Key('welcome-scan'),
                        label: l10n.scanPair,
                        icon: Icons.qr_code_scanner,
                        onPressed: _agreed ? () => context.go('/scan') : null,
                      ),
                      const SizedBox(height: RcSpace.x3),
                      RcSecondaryButton(
                        key: const Key('welcome-add'),
                        label: l10n.addServerManually,
                        icon: Icons.dns_outlined,
                        onPressed: _agreed
                            ? () => context.go('/add-server')
                            : null,
                      ),
                      const SizedBox(height: RcSpace.x4),
                      Row(
                        children: <Widget>[
                          SizedBox(
                            width: 32,
                            height: 32,
                            child: Checkbox(
                              key: const Key('welcome-consent'),
                              value: _agreed,
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(5),
                              ),
                              onChanged: (bool? value) {
                                setState(() => _agreed = value ?? false);
                              },
                            ),
                          ),
                          const SizedBox(width: RcSpace.x2),
                          Expanded(
                            child: Text.rich(
                              TextSpan(
                                style: consent,
                                children: <InlineSpan>[
                                  TextSpan(text: l10n.consentLead),
                                  TextSpan(
                                    text: title(l10n.termsTitle),
                                    style: link,
                                    recognizer: _terms,
                                  ),
                                  TextSpan(text: l10n.consentAnd),
                                  TextSpan(
                                    text: title(l10n.privacyTitle),
                                    style: link,
                                    recognizer: _privacy,
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}

class _ProductName extends ConsumerWidget {
  const _ProductName({required this.style});

  final TextStyle style;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Text(
      brandProductName(ref, AppLocalizations.of(context)),
      textAlign: TextAlign.center,
      style: style,
    );
  }
}

/// Cloud, a phone in the cloud and the phone in hand (02 §5.1), drawn with
/// palette colors so it follows the brand and the theme.
class WelcomeIllustration extends StatelessWidget {
  const WelcomeIllustration({super.key});

  @override
  Widget build(BuildContext context) {
    return CustomPaint(
      size: const Size(260, 190),
      painter: _IllustrationPainter(RcPalette.of(context)),
    );
  }
}

class _IllustrationPainter extends CustomPainter {
  _IllustrationPainter(this.palette);

  final RcPalette palette;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 260, size.height / 190);
    Paint fill(Color color) => Paint()..color = color;
    final Paint ink = Paint()
      ..color = palette.textPrimary
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round;
    RRect box(double x, double y, double w, double h, double r) =>
        RRect.fromRectAndRadius(Rect.fromLTWH(x, y, w, h), Radius.circular(r));

    canvas.drawRRect(box(20, 40, 220, 120, 18), fill(palette.primaryContainer));
    final Path cloud = Path()
      ..moveTo(58, 118)
      ..arcToPoint(const Offset(55, 74.2), radius: const Radius.circular(22))
      ..arcToPoint(const Offset(110, 70), radius: const Radius.circular(29))
      ..arcToPoint(
        const Offset(105.7, 108.6),
        radius: const Radius.circular(19.5),
      );
    canvas.drawPath(cloud, Paint.from(ink)..color = palette.primary);

    canvas.drawRRect(box(150, 18, 70, 140, 14), fill(palette.surface));
    canvas.drawRRect(box(150, 18, 70, 140, 14), ink);
    canvas.drawRRect(
      box(158, 30, 54, 104, 6),
      fill(palette.primary.withValues(alpha: 0.12)),
    );
    final List<Color> apps = <Color>[
      palette.primary,
      palette.warning,
      palette.success,
      palette.primary.withValues(alpha: 0.55),
    ];
    for (int i = 0; i < apps.length; i++) {
      canvas.drawRRect(
        box(166 + (i % 2) * 24, 42 + (i ~/ 2) * 24, 14, 14, 4),
        fill(apps[i]),
      );
    }
    canvas.drawRRect(box(178, 143, 14, 4, 2), fill(palette.textPrimary));

    for (double x = 112; x <= 142; x += 9) {
      canvas.drawCircle(Offset(x, 92), 1.5, fill(palette.textPrimary));
    }

    canvas.drawRRect(box(96, 118, 40, 64, 9), fill(palette.surface));
    canvas.drawRRect(box(96, 118, 40, 64, 9), ink);
    canvas.drawRRect(
      box(102, 126, 28, 42, 3),
      fill(palette.primary.withValues(alpha: 0.25)),
    );
  }

  @override
  bool shouldRepaint(_IllustrationPainter oldDelegate) =>
      oldDelegate.palette != palette;
}
