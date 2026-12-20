import 'dart:async';
import 'dart:io';
import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/features/devices/detail/detail_action.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/features/devices/devices_controller.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_capture.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_store.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class ConnectPage extends ConsumerStatefulWidget {
  const ConnectPage({required this.instanceId, this.tool, super.key});

  final String instanceId;

  /// A detail-page quick action to run once the stream is up.
  final QuickAction? tool;

  String get streamLocation {
    final QuickAction? action = tool;
    final String base = '/devices/$instanceId/stream';
    return action == null ? base : '$base?tool=${action.id}';
  }

  @override
  ConsumerState<ConnectPage> createState() => _ConnectPageState();
}

class _ConnectPageState extends ConsumerState<ConnectPage> {
  String? _thumbnailPath;
  String _deviceName = '';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(_connect());
      unawaited(_loadBackdrop());
    });
  }

  Future<void> _loadBackdrop() async {
    final ThumbnailStore? store = await openThumbnailStore();
    if (!mounted) return;
    final DevicesState? devices = ref
        .read(devicesControllerProvider)
        .asData
        ?.value;
    String name = '';
    if (devices != null) {
      for (final row in devices.rows) {
        if (row.id == widget.instanceId) name = row.displayName;
      }
    }
    final String? path = store?.pathsFor(
      prefProfileId(ref.read(activeProfileIdProvider)),
    )[widget.instanceId];
    setState(() {
      _deviceName = name;
      _thumbnailPath = path;
    });
  }

  Future<void> _connect() async {
    await ref
        .read(sessionControllerProvider.notifier)
        .connect(widget.instanceId);
    // Resuming a session that was already streaming does not change phase,
    // so the listener below would not fire.
    if (!mounted) return;
    if (ref.read(sessionControllerProvider).snapshot.phase ==
        SessionPhase.streaming) {
      context.go(widget.streamLocation);
    }
  }

  @override
  Widget build(BuildContext context) {
    final SessionView view = ref.watch(sessionControllerProvider);
    ref.listen(sessionControllerProvider, (
      SessionView? previous,
      SessionView next,
    ) {
      if (next.snapshot.phase == SessionPhase.streaming && mounted) {
        context.go(widget.streamLocation);
      }
    });
    return ConnectProgress(
      view: view,
      deviceName: _deviceName,
      backdrop: _thumbnailPath == null
          ? null
          : Image.file(File(_thumbnailPath!), fit: BoxFit.cover),
      onRetry: () {
        unawaited(_connect());
      },
      onBack: () {
        // Leaving before the picture comes up gives the device back; a held
        // control session here is otherwise invisible until it times out.
        unawaited(ref.read(sessionControllerProvider.notifier).release());
        context.go('/devices');
      },
    );
  }
}

class ConnectProgress extends StatelessWidget {
  const ConnectProgress({
    required this.view,
    required this.onRetry,
    required this.onBack,
    this.deviceName = '',
    this.backdrop,
    super.key,
  });

  final SessionView view;
  final VoidCallback onRetry;
  final VoidCallback onBack;
  final String deviceName;
  final Widget? backdrop;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final SessionSnapshot snapshot = view.snapshot;
    final bool blocked = snapshot.occupant != null;
    final bool failed = snapshot.phase == SessionPhase.ended;
    final String? failure = view.failureMessage;
    return Scaffold(
      backgroundColor: RcPalette.streamCanvas,
      body: Stack(
        fit: StackFit.expand,
        children: <Widget>[
          const ColoredBox(
            key: Key('connect-plain'),
            color: RcPalette.streamCanvas,
          ),
          if (backdrop != null)
            ImageFiltered(
              key: const Key('connect-blur'),
              imageFilter: ImageFilter.blur(sigmaX: 60, sigmaY: 60),
              child: backdrop!,
            ),
          if (backdrop != null)
            ColoredBox(color: Colors.black.withValues(alpha: 0.55)),
          SafeArea(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: <Widget>[
                _Step(label: l10n.connectAcquire, status: _status(snapshot, 1)),
                _Step(
                  label: l10n.connectNegotiate,
                  status: _status(snapshot, 2),
                ),
                _Step(label: l10n.connectWait, status: _status(snapshot, 3)),
                if (deviceName.isNotEmpty) ...<Widget>[
                  const SizedBox(height: RcSpace.lg),
                  Text(
                    deviceName,
                    style: const TextStyle(
                      color: RcPalette.streamOnOverlay,
                      fontSize: 16,
                    ),
                  ),
                ],
                Text(
                  l10n.connectCaption,
                  style: RcType.caption.copyWith(color: RcColors.muted),
                ),
                if (failed && failure != null) ...<Widget>[
                  const SizedBox(height: RcSpace.lg),
                  Text(
                    failure,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      color: RcColors.danger,
                      fontSize: 16,
                    ),
                  ),
                ],
                if (failed) ...<Widget>[
                  const SizedBox(height: RcSpace.lg),
                  if (!blocked)
                    FilledButton(
                      onPressed: onRetry,
                      style: FilledButton.styleFrom(
                        minimumSize: const Size(44, 44),
                      ),
                      child: Text(l10n.connectRetry),
                    ),
                  TextButton(onPressed: onBack, child: Text(l10n.connectBack)),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

enum _StepStatus { pending, active, done, failed }

_StepStatus _status(SessionSnapshot snapshot, int step) {
  final int? failedAt = snapshot.failureStep;
  if (snapshot.phase == SessionPhase.ended && failedAt != null) {
    // Steps after the failure never ran; they are not done.
    if (step == failedAt) return _StepStatus.failed;
    return step < failedAt ? _StepStatus.done : _StepStatus.pending;
  }
  final int current = switch (snapshot.phase) {
    SessionPhase.idle || SessionPhase.acquiring => 1,
    SessionPhase.negotiating => 2,
    SessionPhase.connecting => 3,
    _ => 4,
  };
  if (step < current) return _StepStatus.done;
  if (step == current) return _StepStatus.active;
  return _StepStatus.pending;
}

class _Step extends StatelessWidget {
  const _Step({required this.label, required this.status});

  final String label;
  final _StepStatus status;

  @override
  Widget build(BuildContext context) {
    final Widget icon = switch (status) {
      _StepStatus.pending => const Icon(
        Icons.circle_outlined,
        color: RcColors.muted,
      ),
      _StepStatus.active => const SizedBox(
        key: Key('connect-spinner'),
        width: 20,
        height: 20,
        child: CircularProgressIndicator(strokeWidth: 2),
      ),
      _StepStatus.done => const Icon(
        Icons.check,
        key: Key('connect-check'),
        color: RcColors.success,
      ),
      _StepStatus.failed => const Icon(
        Icons.close,
        key: Key('connect-failed'),
        color: RcColors.danger,
      ),
    };
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: RcSpace.sm),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: <Widget>[
          icon,
          const SizedBox(width: RcSpace.md),
          Text(
            label,
            style: const TextStyle(
              color: RcPalette.streamOnOverlay,
              fontSize: 16,
            ),
          ),
        ],
      ),
    );
  }
}
