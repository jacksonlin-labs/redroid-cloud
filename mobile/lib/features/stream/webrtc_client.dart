import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

import 'package:redroid_mobile/features/stream/offer_session.dart';
import 'package:redroid_mobile/features/stream/track_gate.dart';
import 'package:redroid_mobile/protocol/rc_input/codec.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart';

class WebrtcOfferFactory implements OfferSessionFactory {
  static bool _audioConfigured = false;

  /// The cloud phone's sound is media, not a call: without this Android plays
  /// it through the earpiece at call volume. iOS only plays remote audio and
  /// never opens the microphone. Set once, before the first peer connection.
  static Future<void> _configureAudio() async {
    if (_audioConfigured) return;
    _audioConfigured = true;
    if (defaultTargetPlatform == TargetPlatform.android) {
      // The playback AudioTrack's attributes are fixed when the factory is
      // created, so they must go to initialize() before any other WebRTC
      // call; setAndroidAudioConfiguration alone only changed routing and
      // the track stayed USAGE_VOICE_COMMUNICATION, mono (Pixel 5, LAN).
      // No microphone is captured, so voice processing is bypassed, which
      // also gives stereo output.
      await WebRTC.initialize(
        options: <String, Object>{
          'androidAudioConfiguration': AndroidAudioConfiguration.media.toMap(),
          'bypassVoiceProcessing': true,
        },
      );
      await Helper.setAndroidAudioConfiguration(
        AndroidAudioConfiguration.media,
      );
    } else if (defaultTargetPlatform == TargetPlatform.iOS) {
      await Helper.setAppleAudioIOMode(
        AppleAudioIOMode.remoteOnly,
        preferSpeakerOutput: true,
      );
    }
  }

  @override
  Future<OfferSession> open() async {
    await _configureAudio();
    final RTCVideoRenderer renderer = RTCVideoRenderer();
    await renderer.initialize();
    final RTCPeerConnection peer = await createPeerConnection({
      'iceServers': <Object>[],
      'sdpSemantics': 'unified-plan',
    });
    await peer.addTransceiver(
      kind: RTCRtpMediaType.RTCRtpMediaTypeVideo,
      init: RTCRtpTransceiverInit(direction: TransceiverDirection.RecvOnly),
    );
    await peer.addTransceiver(
      kind: RTCRtpMediaType.RTCRtpMediaTypeAudio,
      init: RTCRtpTransceiverInit(direction: TransceiverDirection.RecvOnly),
    );
    final RTCDataChannelInit channelInit = RTCDataChannelInit();
    final RTCDataChannel channel = await peer.createDataChannel(
      'input',
      channelInit,
    );
    return _WebrtcOffer(peer: peer, channel: channel, renderer: renderer);
  }
}

class _WebrtcOffer implements OfferSession {
  _WebrtcOffer({
    required this._peer,
    required this._channel,
    required this._renderer,
  });

  final RTCPeerConnection _peer;
  final RTCDataChannel _channel;
  final RTCVideoRenderer _renderer;
  OfferEvents? _events;
  bool _closed = false;
  bool _audioEnabled = true;
  final TrackGate<RTCTrackEvent> _tracks = TrackGate<RTCTrackEvent>();

  @override
  Future<Uint8List?> captureFrame() async {
    // track.captureFrame looks the track up through getTrackForId; see
    // TrackGate for why that waits for every track.
    if (!_tracks.isOpen) return null;
    final List<RTCRtpReceiver> receivers = await _peer.getReceivers();
    for (final RTCRtpReceiver receiver in receivers) {
      final MediaStreamTrack? track = receiver.track;
      if (track == null || track.kind != 'video') continue;
      final ByteBuffer buffer = await track.captureFrame();
      return Uint8List.view(buffer);
    }
    return null;
  }

  @override
  Future<void> setAudioEnabled(bool enabled) async {
    _audioEnabled = enabled;
    // Before the gate opens the audio track has not been handled yet; its
    // handler applies _audioEnabled then.
    if (!_tracks.isOpen) return;
    final List<RTCRtpReceiver> receivers = await _peer.getReceivers();
    for (final RTCRtpReceiver receiver in receivers) {
      final MediaStreamTrack? track = receiver.track;
      if (track != null && track.kind == 'audio') track.enabled = enabled;
    }
  }

  @override
  Widget? get videoView {
    return RendererBound(
      renderer: _renderer,
      builder: () => RTCVideoView(
        _renderer,
        objectFit: RTCVideoViewObjectFit.RTCVideoViewObjectFitContain,
      ),
    );
  }

  @override
  void bind(OfferEvents events) {
    _events = events;
    _renderer.onFirstFrameRendered = () {
      _events?.onFirstFrame();
    };
    _peer.onTrack = (RTCTrackEvent event) {
      for (final RTCTrackEvent ready in _tracks.arrive(event)) {
        _handleTrack(ready);
      }
    };
    _peer.onIceConnectionState = (RTCIceConnectionState state) {
      if (state == RTCIceConnectionState.RTCIceConnectionStateDisconnected) {
        _events?.onIceDisconnected();
      } else if (state ==
              RTCIceConnectionState.RTCIceConnectionStateConnected ||
          state == RTCIceConnectionState.RTCIceConnectionStateCompleted) {
        _events?.onIceRecovered();
      } else if (state == RTCIceConnectionState.RTCIceConnectionStateFailed) {
        _events?.onIceFailed();
      }
    };
    _channel.onMessage = (RTCDataChannelMessage message) {
      if (!message.isBinary) return;
      final RcMessage decoded = decode(message.binary);
      if (decoded is VideoMeta) {
        _events?.onVideoMeta(decoded);
      } else if (decoded is SessionEnded) {
        _events?.onSessionEnded(decoded.reason);
      } else if (decoded is ClipboardUpdate) {
        _events?.onClipboard?.call(decoded.text);
      } else if (decoded is Pong) {
        _events?.onPong?.call(decoded);
      }
    };
  }

  void _handleTrack(RTCTrackEvent event) {
    if (_closed) return;
    if (event.track.kind == 'audio') {
      event.track.enabled = _audioEnabled;
      return;
    }
    if (event.track.kind != 'video' || event.streams.isEmpty) return;
    unawaited(_attachVideo(event.streams.first, event.track.id));
  }

  /// Attaches the renderer by track id. The `srcObject` setter looks the
  /// stream up in the plugin's remoteStreams, which Android fills from
  /// onAddStream; when Dart's onTrack got there first the lookup returned
  /// null, the renderer attached nothing and the setter dropped the error.
  /// The first frame never came and the attempt timed out after 15 s (Pixel 5,
  /// LAN, first connect after a gateway restart). The track id path finds the
  /// track through the transceivers instead.
  Future<void> _attachVideo(MediaStream stream, String? trackId) async {
    try {
      await _renderer.setSrcObject(stream: stream, trackId: trackId);
    } on Object {
      if (_closed) return;
      // Nothing will render on this peer: retry like a failed transport.
      _events?.onIceFailed();
    }
  }

  @override
  Future<String> localOffer() async {
    final Completer<void> gathered = Completer<void>();
    _peer.onIceGatheringState = (RTCIceGatheringState state) {
      if (state == RTCIceGatheringState.RTCIceGatheringStateComplete &&
          !gathered.isCompleted) {
        gathered.complete();
      }
    };
    final RTCSessionDescription offer = await _peer.createOffer();
    await _peer.setLocalDescription(offer);
    if (_peer.iceGatheringState ==
            RTCIceGatheringState.RTCIceGatheringStateComplete &&
        !gathered.isCompleted) {
      gathered.complete();
    }
    await gathered.future;
    if (_closed) throw StateError('peer closed before the offer was ready');
    final RTCSessionDescription? local = await _peer.getLocalDescription();
    final String? sdp = local?.sdp;
    if (sdp == null || sdp.isEmpty) {
      throw StateError('local offer is empty');
    }
    return sdp;
  }

  @override
  Future<void> setAnswer(String sdp) async {
    _tracks.expect(sendingMediaSections(sdp));
    await _peer.setRemoteDescription(RTCSessionDescription(sdp, 'answer'));
  }

  @override
  Future<InboundVideoSample?> videoStats() async {
    if (_closed) return null;
    final List<StatsReport> reports = await _peer.getStats();
    for (final StatsReport report in reports) {
      if (report.type != 'inbound-rtp') continue;
      final Map<Object?, Object?> values = Map<Object?, Object?>.of(
        report.values,
      );
      final Object? kind = values['kind'] ?? values['mediaType'];
      if (kind != 'video') continue;
      return InboundVideoSample(
        bytesReceived: _statInt(values['bytesReceived']),
        framesDecoded: _statInt(values['framesDecoded']),
        packetsLost: _statInt(values['packetsLost']),
        packetsReceived: _statInt(values['packetsReceived']),
        jitterSeconds: _statDouble(values['jitter']),
        decoder: _statString(values['decoderImplementation']),
      );
    }
    return null;
  }

  @override
  Future<void> send(RcMessage message) async {
    if (_closed) return;
    if (_channel.state != RTCDataChannelState.RTCDataChannelOpen) return;
    await _channel.send(RTCDataChannelMessage.fromBinary(encode(message)));
  }

  @override
  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    // Peer first, then dispose, which also disposes its data channels. The
    // old order (channel, then peer, never dispose) left a peer and its
    // decoder running after the gateway ended a stream, until the next
    // connect tore it down in the middle of the new peer's setup. Closing the
    // channel after the peer instead aborts in libwebrtc on the signaling
    // thread when the channel is still open (Pixel 5, connect timeout).
    await _peer.close();
    _renderer.srcObject = null;
    await _renderer.dispose();
    await _peer.dispose();
  }
}

// libwebrtc reports numbers as num or as strings depending on the platform.
int _statInt(Object? value) {
  if (value is num) return value.toInt();
  if (value is String) return num.tryParse(value)?.toInt() ?? 0;
  return 0;
}

double _statDouble(Object? value) {
  if (value is num) return value.toDouble();
  if (value is String) return double.tryParse(value) ?? 0;
  return 0;
}

String _statString(Object? value) => value is String ? value : '';

/// Rebuilds [builder] whenever the renderer's value changes.
///
/// RTCVideoView picks Texture or its placeholder from `renderVideo` when it is
/// built and never looks again. The session keeps one videoView widget per
/// stream; when a stream opens on a control page that is already showing
/// (continue after disconnect, quality switch) that widget is built before the
/// track arrives, and the placeholder stayed: a black screen over a working
/// stream on LAN.
class RendererBound extends StatelessWidget {
  const RendererBound({
    required this.renderer,
    required this.builder,
    super.key,
  });

  final ValueListenable<Object?> renderer;
  final Widget Function() builder;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<Object?>(
      valueListenable: renderer,
      builder: (BuildContext context, Object? value, Widget? child) =>
          builder(),
    );
  }
}
