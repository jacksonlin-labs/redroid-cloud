import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/features/stream/debug_stats.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class DebugPanel extends StatelessWidget {
  const DebugPanel({required this.stats, required this.onCopy, super.key});

  final DebugStats stats;
  final void Function(String text) onCopy;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final String text = debugReadout(l10n, stats);
    return Material(
      color: RcPalette.streamOverlay,
      child: Padding(
        padding: const EdgeInsets.all(8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(
                key: const Key('debug-copy'),
                onPressed: () => onCopy(text),
                child: Text(l10n.debugCopy),
              ),
            ),
            Text(
              text,
              style: const TextStyle(
                fontFamily: 'monospace',
                fontSize: 13,
                color: RcPalette.streamOnOverlay,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

String debugReadout(AppLocalizations l10n, DebugStats stats) {
  final int? fromTap = stats.firstFrameFromTapMs;
  return <String>[
    if (fromTap != null) l10n.debugFirstFrameFromTap(fromTap),
    l10n.debugRtt(stats.p50, stats.p95),
    l10n.debugVideo(
      stats.width,
      stats.height,
      stats.fps,
      stats.kbps,
      stats.targetKbps,
    ),
    l10n.debugLoss(stats.packetsLost),
    l10n.debugJitter(stats.jitterMs),
    l10n.debugDecoder(stats.decoder),
    l10n.debugEpoch(stats.epoch),
    stats.streamId,
  ].join('\n');
}
