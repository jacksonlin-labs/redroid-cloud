import 'package:flutter/widgets.dart';
import 'package:flutter/foundation.dart';

import 'package:redroid_mobile/protocol/rc_input/messages.dart';

class OfferEvents {
  const OfferEvents({
    required this.onFirstFrame,
    required this.onIceDisconnected,
    required this.onIceRecovered,
    required this.onIceFailed,
    required this.onVideoMeta,
    required this.onSessionEnded,
    this.onClipboard,
    this.onPong,
  });

  final void Function() onFirstFrame;
  final void Function() onIceDisconnected;
  final void Function() onIceRecovered;
  final void Function() onIceFailed;
  final void Function(VideoMeta meta) onVideoMeta;
  final void Function(String reason) onSessionEnded;
  final void Function(String text)? onClipboard;
  final void Function(Pong pong)? onPong;
}

/// A recvonly peer that yields one non-trickle offer.
abstract class OfferSession {
  Future<String> localOffer();

  Future<void> setAnswer(String sdp);

  void bind(OfferEvents events);

  Widget? get videoView => null;

  Future<void> send(RcMessage message);

  Future<void> setAudioEnabled(bool enabled) async {}

  /// Cumulative inbound video counters, or null when there are none yet.
  Future<InboundVideoSample?> videoStats() async => null;

  /// One PNG frame from the remote video track, or null when there is none.
  Future<Uint8List?> captureFrame() async => null;

  Future<void> close();
}

/// Cumulative counters from the inbound-rtp video report.
class InboundVideoSample {
  const InboundVideoSample({
    required this.bytesReceived,
    required this.framesDecoded,
    required this.packetsLost,
    this.packetsReceived = 0,
    required this.jitterSeconds,
    required this.decoder,
  });

  final int bytesReceived;
  final int framesDecoded;
  final int packetsLost;
  final int packetsReceived;
  final double jitterSeconds;
  final String decoder;
}

abstract class OfferSessionFactory {
  Future<OfferSession> open();
}
