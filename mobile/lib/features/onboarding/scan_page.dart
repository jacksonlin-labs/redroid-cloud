import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:url_launcher/url_launcher.dart';

import 'package:redroid_mobile/core/server/pair_uri.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/features/onboarding/pending_pair.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

class ScanPage extends ConsumerStatefulWidget {
  const ScanPage({super.key});

  @override
  ConsumerState<ScanPage> createState() => _ScanPageState();
}

class _ScanPageState extends ConsumerState<ScanPage>
    with SingleTickerProviderStateMixin {
  final MobileScannerController _scanner = MobileScannerController();
  late final AnimationController _sweep = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1600),
  )..repeat();
  bool _denied = false;
  bool _handled = false;

  @override
  void dispose() {
    _sweep.dispose();
    _scanner.dispose();
    super.dispose();
  }

  void _onDetect(BarcodeCapture capture) {
    if (_handled) return;
    final AppLocalizations l10n = AppLocalizations.of(context);
    for (final Barcode barcode in capture.barcodes) {
      final String? raw = barcode.rawValue;
      if (raw == null || raw.isEmpty) continue;
      final PairParse parsed = parsePairUri(raw);
      if (parsed is PairUri) {
        _handled = true;
        ref.read(pendingPairProvider.notifier).remember(parsed);
        context.go('/connect-server');
        return;
      }
      final String message = parsed is PairUriUnsupportedVersion
          ? l10n.qrUnsupported
          : l10n.notPairQr;
      showRcToast(context, message, success: false);
      return;
    }
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    if (_denied) {
      return Scaffold(
        body: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: <Widget>[
            RestrictedState(
              icon: Icons.photo_camera_outlined,
              title: l10n.cameraRequired,
              body: l10n.cameraRequired,
              actionLabel: l10n.openSettings,
              onAction: () {
                unawaited(
                  launchUrl(
                    Uri.parse('app-settings:'),
                    mode: LaunchMode.externalApplication,
                  ),
                );
              },
            ),
            TextButton(
              onPressed: () => context.go('/add-server'),
              child: Text(l10n.addServerManually),
            ),
          ],
        ),
      );
    }
    return Scaffold(
      backgroundColor: RcPalette.streamCanvas,
      body: Stack(
        children: <Widget>[
          MobileScanner(
            controller: _scanner,
            onDetect: _onDetect,
            errorBuilder: (BuildContext context, MobileScannerException error) {
              if (error.errorCode == MobileScannerErrorCode.permissionDenied) {
                WidgetsBinding.instance.addPostFrameCallback((_) {
                  if (mounted) setState(() => _denied = true);
                });
              }
              return const SizedBox.shrink();
            },
          ),
          SafeArea(
            child: Padding(
              padding: const EdgeInsets.all(RcSpace.md),
              child: Row(
                children: <Widget>[
                  IconButton(
                    onPressed: () => context.go('/welcome'),
                    icon: Icon(
                      Icons.arrow_back,
                      color: RcPalette.streamOnOverlay,
                    ),
                  ),
                  const Spacer(),
                  IconButton(
                    onPressed: () => _scanner.toggleTorch(),
                    icon: Icon(
                      Icons.flashlight_on_outlined,
                      color: RcPalette.streamOnOverlay,
                    ),
                  ),
                ],
              ),
            ),
          ),
          Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                SizedBox(
                  width: 240,
                  height: 240,
                  child: AnimatedBuilder(
                    animation: _sweep,
                    builder: (BuildContext context, Widget? child) {
                      return CustomPaint(
                        painter: _FramePainter(
                          RcPalette.streamOnOverlay,
                          palette.primary,
                          _sweep.value,
                        ),
                      );
                    },
                  ),
                ),
                const SizedBox(height: RcSpace.lg),
                Text(
                  l10n.scanHint,
                  style: RcType.body.copyWith(color: RcPalette.streamOnOverlay),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _FramePainter extends CustomPainter {
  _FramePainter(this.corner, this.line, this.progress);

  final Color corner;
  final Color line;
  final double progress;

  @override
  void paint(Canvas canvas, Size size) {
    final Paint paint = Paint()
      ..color = corner
      ..strokeWidth = 3
      ..style = PaintingStyle.stroke;
    const double arm = 28;
    final Path path = Path()
      ..moveTo(0, arm)
      ..lineTo(0, 0)
      ..lineTo(arm, 0)
      ..moveTo(size.width - arm, 0)
      ..lineTo(size.width, 0)
      ..lineTo(size.width, arm)
      ..moveTo(size.width, size.height - arm)
      ..lineTo(size.width, size.height)
      ..lineTo(size.width - arm, size.height)
      ..moveTo(arm, size.height)
      ..lineTo(0, size.height)
      ..lineTo(0, size.height - arm);
    canvas.drawPath(path, paint);
    final double y = size.height * progress;
    canvas.drawLine(
      Offset(8, y),
      Offset(size.width - 8, y),
      Paint()
        ..color = line
        ..strokeWidth = 2,
    );
  }

  @override
  bool shouldRepaint(_FramePainter oldDelegate) =>
      oldDelegate.progress != progress;
}
