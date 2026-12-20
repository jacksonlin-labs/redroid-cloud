import 'package:redroid_mobile/features/stream/offer_session.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart';

enum DelayTone { good, fair, poor }

DelayTone delayTone(int milliseconds) {
  if (milliseconds <= 50) return DelayTone.good;
  if (milliseconds <= 150) return DelayTone.fair;
  return DelayTone.poor;
}

class DebugStats {
  DebugStats({
    this.rttP50 = 0,
    this.rttP95 = 0,
    this.latestRtt = 0,
    this.width = 0,
    this.height = 0,
    this.fps = 0,
    this.kbps = 0,
    this.targetKbps = 0,
    this.packetsLost = 0,
    this.lossPct = 0,
    this.jitterMs = 0,
    this.decoder = '',
    this.epoch = 0,
    this.streamId = '',
    this.firstFrameFromTapMs,
  });

  int rttP50;
  int rttP95;
  int latestRtt;
  int width;
  int height;
  int fps;

  /// Measured from inbound-rtp between two samples.
  int kbps;

  /// The selected profile's encoder bitrate.
  int targetKbps;
  int packetsLost;
  double lossPct;
  int sampleSeq = 0;
  int jitterMs;
  String decoder;
  int epoch;
  String streamId;

  /// Milliseconds from the connect tap to the first picture. Null until then.
  int? firstFrameFromTapMs;
  final List<int> _samples = <int>[];
  InboundVideoSample? _lastInbound;
  int? _lastInboundMs;

  int get p50 => rttP50;

  /// What the debug panel shows, for the diagnostics bundle (C53). No
  /// tokens or addresses: the stream id is an opaque server id.
  Map<String, Object?> toSnapshot() => <String, Object?>{
    'rttP50': rttP50,
    'rttP95': rttP95,
    'latestRtt': latestRtt,
    'width': width,
    'height': height,
    'fps': fps,
    'kbps': kbps,
    'targetKbps': targetKbps,
    'packetsLost': packetsLost,
    'lossPct': lossPct,
    'jitterMs': jitterMs,
    'decoder': decoder,
    'epoch': epoch,
    'streamId': streamId,
    'firstFrameFromTapMs': firstFrameFromTapMs,
  };

  int get p95 => rttP95;

  /// Every PONG with its wall-clock time (last [rttTimelineLimit]), so a slow
  /// tail can be lined up against what else happened then (MC-T6-fix-4).
  static const int rttTimelineLimit = 600;
  final List<({int atMs, int rttMs})> rttTimeline = <({int atMs, int rttMs})>[];

  void addRtt(int sample, {int? atMs}) {
    _samples.add(sample);
    if (atMs != null) {
      rttTimeline.add((atMs: atMs, rttMs: sample));
      if (rttTimeline.length > rttTimelineLimit) rttTimeline.removeAt(0);
    }
    latestRtt = sample;
    final List<int> ordered = List<int>.of(_samples)..sort();
    rttP50 = _rank(ordered, 50);
    rttP95 = _rank(ordered, 95);
  }

  void applyFrame({
    required StreamProfile profile,
    required int width,
    required int height,
    required int epoch,
    required String streamId,
  }) {
    final StreamProfileSpec spec = streamProfileSpec(profile);
    if (streamId != this.streamId) {
      // A new stream restarts the counters; drop the old baseline.
      _lastInbound = null;
      _lastInboundMs = null;
      fps = 0;
      kbps = 0;
    }
    this.width = width;
    this.height = height;
    targetKbps = spec.bitRate ~/ 1000;
    this.epoch = epoch;
    this.streamId = streamId;
  }

  /// Turns two cumulative samples into fps and kbps over the interval.
  void applyInbound(InboundVideoSample sample, {required int atMs}) {
    packetsLost = sample.packetsLost;
    jitterMs = (sample.jitterSeconds * 1000).round();
    if (sample.decoder.isNotEmpty) decoder = sample.decoder;
    final InboundVideoSample? last = _lastInbound;
    final int? lastMs = _lastInboundMs;
    _lastInbound = sample;
    _lastInboundMs = atMs;
    if (last == null || lastMs == null) return;
    final int elapsedMs = atMs - lastMs;
    final int bytes = sample.bytesReceived - last.bytesReceived;
    final int frames = sample.framesDecoded - last.framesDecoded;
    if (elapsedMs <= 0 || bytes < 0 || frames < 0) return;
    kbps = (bytes * 8 / elapsedMs).round();
    fps = (frames * 1000 / elapsedMs).round();
    final int lost = sample.packetsLost - last.packetsLost;
    final int received = sample.packetsReceived - last.packetsReceived;
    final int total = lost + received;
    if (lost >= 0 && received >= 0 && total > 0) {
      lossPct = lost * 100 / total;
    }
    sampleSeq += 1;
  }

  int _rank(List<int> ordered, int percent) {
    final int index = ((percent * ordered.length) / 100).ceil() - 1;
    final int safe = index < 0 ? 0 : index;
    return ordered[safe];
  }
}

class RttProbe {
  int _seq = 0;
  int? _pending;

  /// clientTs is a u32 on the wire: send the low 32 bits of the millisecond
  /// clock. Passing epoch milliseconds made the encoder throw, so no PING
  /// ever left the App and RTT stayed 0/0 on LAN.
  Ping ping({required int clientTs}) {
    final int seq = _seq;
    _seq = (_seq + 1) & 0xffff;
    _pending = seq;
    return Ping(seq: seq, clientTs: clientTs & 0xffffffff);
  }

  int? rtt(Pong pong, {required int nowMs}) {
    if (pong.seq != _pending) return null;
    _pending = null;
    // Modulo 2^32, so a wrap of the low 32 bits between send and echo is fine.
    return ((nowMs & 0xffffffff) - pong.clientTs) & 0xffffffff;
  }
}
