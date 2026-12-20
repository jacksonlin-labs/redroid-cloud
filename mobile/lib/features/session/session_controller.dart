import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/security/app_lock.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_capture.dart';
import 'package:redroid_mobile/features/session/session_coordinator.dart';
import 'package:redroid_mobile/features/stream/offer_session.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';
import 'package:redroid_mobile/features/stream/webrtc_client.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart';

final Provider<OfferSessionFactory> offerSessionFactoryProvider =
    Provider<OfferSessionFactory>((Ref ref) {
      return WebrtcOfferFactory();
    });

class SessionController extends Notifier<SessionView> {
  SessionCoordinator? _coordinator;

  @override
  SessionView build() {
    final SessionCoordinator coordinator = SessionCoordinator(
      client: ref.watch(sessionClientProvider),
      mediaFactory: ref.watch(offerSessionFactoryProvider),
      wait: Future<void>.delayed,
      clock: (Duration delay, void Function() fire) {
        final Timer timer = Timer(delay, fire);
        return timer.cancel;
      },
      onRenewal: (phase) {
        ref.read(renewalPhaseProvider.notifier).update(phase);
      },
      onChanged: () {
        final SessionCoordinator? current = _coordinator;
        if (current == null) return;
        state = current.view();
      },
      thumbnails: openThumbnailStore,
      profileId: () => prefProfileId(ref.read(activeProfileIdProvider)),
      blockScreenCapture: () =>
          ref.read(mobilePolicyProvider).blockScreenCapture,
    );
    _coordinator = coordinator;
    ref.onDispose(() {
      unawaited(coordinator.dispose());
    });
    return coordinator.view();
  }

  SessionCoordinator _core() {
    final SessionCoordinator? coordinator = _coordinator;
    if (coordinator == null) {
      throw StateError('session controller is not ready');
    }
    return coordinator;
  }

  Future<void> connect(String instanceId) {
    return _core().connect(instanceId);
  }

  Future<void> background() {
    return _core().background();
  }

  Future<void> foreground() {
    return _core().foreground();
  }

  Future<void> disconnect() {
    return _core().disconnect();
  }

  Future<void> continueSession() {
    return _core().continueSession();
  }

  Future<void> release() {
    return _core().release();
  }

  Future<void> switchTo(String instanceId) {
    return _core().switchTo(instanceId);
  }

  Future<void> switchProfile(StreamProfile profile) {
    return _core().switchProfile(profile);
  }

  Future<void> setSound(bool on) {
    return _core().setSound(on);
  }

  void bindPointerCancel(Future<void> Function()? cancel) {
    _core().bindPointerCancel(cancel);
  }

  void bindDeviceClipboard(void Function(String text)? handler) {
    _core().bindDeviceClipboard(handler);
  }

  Future<void> sendInput(RcMessage message) {
    return _core().sendInput(message);
  }

  Future<Uint8List?> captureFrame() {
    return _core().captureFrame();
  }
}

final NotifierProvider<SessionController, SessionView>
sessionControllerProvider = NotifierProvider<SessionController, SessionView>(
  SessionController.new,
);

class ContentRectController extends Notifier<Rect> {
  @override
  Rect build() => Rect.zero;

  void update(Rect next) {
    if (state == next) return;
    state = next;
  }
}

final NotifierProvider<ContentRectController, Rect> contentRectProvider =
    NotifierProvider<ContentRectController, Rect>(ContentRectController.new);
