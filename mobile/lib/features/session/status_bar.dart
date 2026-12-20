import 'dart:async';

import 'dart:ui';

import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/readouts.dart';
import 'package:redroid_mobile/features/stream/debug_stats.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// 02 §5.10 status strip: back (disconnect, keep control), device name,
/// signal bars and delay, quality badge, tools. streamOverlay with a blur,
/// 44 pt; shown for 3 s on entry and whenever the top 24 pt is tapped.
class StreamStatusBar extends StatefulWidget {
  const StreamStatusBar({
    required this.deviceName,
    required this.delayMs,
    required this.profile,
    required this.soundOn,
    this.automatic = false,
    this.onBack,
    this.onTools,
    super.key,
  });

  final String deviceName;
  final int? delayMs;
  final StreamProfile profile;
  final bool soundOn;
  final bool automatic;
  final VoidCallback? onBack;
  final VoidCallback? onTools;

  @override
  State<StreamStatusBar> createState() => _StreamStatusBarState();
}

class _StreamStatusBarState extends State<StreamStatusBar> {
  bool _visible = false;
  Timer? _hide;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _show();
    });
  }

  @override
  void dispose() {
    _hide?.cancel();
    super.dispose();
  }

  void _show() {
    _hide?.cancel();
    setState(() => _visible = true);
    _hide = Timer(RcMotion.autoHide, () {
      if (!mounted) return;
      setState(() => _visible = false);
    });
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final int? delay = widget.delayMs;
    final double top = MediaQuery.paddingOf(context).top;
    const TextStyle ink = TextStyle(color: RcPalette.streamOnOverlay);
    final String quality = widget.automatic
        ? l10n.qualityAuto(_profileLabel(l10n, widget.profile))
        : _profileLabel(l10n, widget.profile);
    return Stack(
      children: <Widget>[
        Listener(
          key: const Key('status-hot-zone'),
          behavior: HitTestBehavior.translucent,
          onPointerDown: (PointerDownEvent event) => _show(),
          child: SizedBox(height: top + 24, width: double.infinity),
        ),
        AnimatedSlide(
          offset: _visible ? Offset.zero : const Offset(0, -1),
          duration: RcMotion.base,
          curve: RcMotion.standard,
          child: IgnorePointer(
            ignoring: !_visible,
            child: ClipRect(
              child: BackdropFilter(
                filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
                child: Material(
                  key: const Key('status-bar'),
                  color: RcPalette.streamOverlay,
                  child: Padding(
                    padding: EdgeInsets.fromLTRB(
                      RcSpace.x1,
                      top,
                      RcSpace.x1,
                      0,
                    ),
                    child: SizedBox(
                      height: 44,
                      child: Row(
                        children: <Widget>[
                          _StripButton(
                            key: const Key('status-back'),
                            icon: Icons.chevron_left,
                            label: MaterialLocalizations.of(context)
                                .backButtonTooltip,
                            onPressed: widget.onBack,
                          ),
                          Expanded(
                            child: Text(
                              widget.deviceName,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: ink.copyWith(
                                fontSize: 15,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          if (delay != null) ...<Widget>[
                            SignalBars(milliseconds: delay),
                            const SizedBox(width: RcSpace.x1),
                            Text(
                              key: const Key('status-delay'),
                              l10n.statusDelay(delay),
                              style: RcType.mono.copyWith(
                                color: delayColor(delay),
                              ),
                            ),
                            const SizedBox(width: RcSpace.x2),
                          ],
                          Container(
                            height: 24,
                            padding: const EdgeInsets.symmetric(
                              horizontal: RcSpace.x2,
                            ),
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: RcPalette.streamChip,
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Text(
                              quality,
                              style: ink.copyWith(
                                fontSize: 11,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          if (!widget.soundOn)
                            const Padding(
                              padding: EdgeInsets.only(left: RcSpace.x2),
                              child: Icon(
                                Icons.volume_off,
                                color: RcPalette.streamOnOverlay,
                                size: 16,
                              ),
                            ),
                          _StripButton(
                            key: const Key('status-tools'),
                            icon: Icons.more_horiz,
                            label: l10n.navMore,
                            onPressed: widget.onTools,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }

  String _profileLabel(AppLocalizations l10n, StreamProfile profile) {
    switch (profile) {
      case StreamProfile.smooth:
        return l10n.qualitySmooth;
      case StreamProfile.standard:
        return l10n.qualityStandard;
      case StreamProfile.high:
        return l10n.qualityHigh;
    }
  }
}

class _StripButton extends StatelessWidget {
  const _StripButton({
    required this.icon,
    required this.label,
    required this.onPressed,
    super.key,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: label,
      child: Listener(
        behavior: HitTestBehavior.opaque,
        onPointerUp: onPressed == null ? null : (_) => onPressed!(),
        child: SizedBox(
          width: 44,
          height: 44,
          child: Icon(icon, color: RcPalette.streamOnOverlay, size: 24),
        ),
      ),
    );
  }
}

Color delayColor(int milliseconds) {
  switch (delayTone(milliseconds)) {
    case DelayTone.good:
      return RcColors.success;
    case DelayTone.fair:
      return RcColors.warning;
    case DelayTone.poor:
      return RcColors.danger;
  }
}
