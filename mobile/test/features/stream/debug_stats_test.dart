import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/session/revoked_dialog.dart';
import 'package:redroid_mobile/features/stream/debug_stats.dart';
import 'package:redroid_mobile/features/stream/offer_session.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';
import 'package:redroid_mobile/protocol/rc_input/codec.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart';

void main() {
  test('p50 and p95 use nearest rank on the RTT samples', () {
    final DebugStats stats = DebugStats();
    for (final int sample in <int>[10, 20, 30, 40, 100]) {
      stats.addRtt(sample);
    }

    expect(stats.p50, 30);
    expect(stats.p95, 100);
    expect(stats.latestRtt, 100);
  });

  test('the RTT timeline keeps each PONG with its time, bounded', () {
    final DebugStats stats = DebugStats()
      ..addRtt(12, atMs: 1000)
      ..addRtt(30);
    expect(stats.rttTimeline, <({int atMs, int rttMs})>[
      (atMs: 1000, rttMs: 12),
    ]);

    for (int i = 0; i < DebugStats.rttTimelineLimit + 5; i++) {
      stats.addRtt(i, atMs: 2000 + i);
    }
    expect(stats.rttTimeline.length, DebugStats.rttTimelineLimit);
    expect(stats.rttTimeline.last.rttMs, DebugStats.rttTimelineLimit + 4);
  });

  test('resolution and bitrate follow the selected profile and frame size', () {
    final DebugStats smooth = DebugStats()
      ..applyFrame(
        profile: StreamProfile.smooth,
        width: 720,
        height: 1280,
        epoch: 2,
        streamId: 'stream-s',
      );
    final DebugStats standard = DebugStats()
      ..applyFrame(
        profile: StreamProfile.standard,
        width: 1080,
        height: 2400,
        epoch: 1,
        streamId: 'stream-a',
      );
    final DebugStats high = DebugStats()
      ..applyFrame(
        profile: StreamProfile.high,
        width: 1440,
        height: 3120,
        epoch: 3,
        streamId: 'stream-h',
      );

    expect(smooth.width, 720);
    expect(smooth.targetKbps, 2000);
    expect(standard.width, 1080);
    expect(standard.targetKbps, 4000);
    expect(high.width, 1440);
    expect(high.targetKbps, 8000);
    expect(high.fps, 0);
    expect(high.epoch, 3);
    expect(high.streamId, 'stream-h');
  });

  test('a matching PONG is the elapsed time and a stale seq is ignored', () {
    final RttProbe probe = RttProbe();

    final Ping ping = probe.ping(clientTs: 1000);
    expect(ping.seq, 0);
    expect(ping.clientTs, 1000);
    expect(probe.rtt(const Pong(seq: 0, clientTs: 1000), nowMs: 1024), 24);
    expect(probe.rtt(const Pong(seq: 9, clientTs: 1000), nowMs: 1100), isNull);
  });

  test('delay color breaks at 50ms and 150ms', () {
    expect(delayTone(50), DelayTone.good);
    expect(delayTone(51), DelayTone.fair);
    expect(delayTone(150), DelayTone.fair);
    expect(delayTone(151), DelayTone.poor);
  });

  test('a remote session end opens the revoked dialog', () {
    expect(showsRevokedDialog('CONTROL_SESSION_REVOKED'), isTrue);
    expect(showsRevokedDialog('CONTROL_SESSION_RELEASED'), isTrue);
    expect(showsRevokedDialog('released'), isFalse);
    expect(showsRevokedDialog('reconnect-exhausted'), isFalse);
    expect(showsRevokedDialog(null), isFalse);
  });

  test('measured fps and kbps come from two inbound samples', () {
    final DebugStats stats = DebugStats()
      ..applyFrame(
        profile: StreamProfile.standard,
        width: 576,
        height: 1280,
        epoch: 1,
        streamId: 'stream-1',
      );
    stats.applyInbound(
      const InboundVideoSample(
        bytesReceived: 1000000,
        framesDecoded: 100,
        packetsLost: 0,
        jitterSeconds: 0.004,
        decoder: 'MediaCodecVideoDecoder',
      ),
      atMs: 10000,
    );
    expect(stats.kbps, 0, reason: 'one sample has no interval yet');
    expect(stats.jitterMs, 4);
    expect(stats.decoder, 'MediaCodecVideoDecoder');

    stats.applyInbound(
      const InboundVideoSample(
        bytesReceived: 1500000,
        framesDecoded: 160,
        packetsLost: 3,
        jitterSeconds: 0.012,
        decoder: '',
      ),
      atMs: 12000,
    );
    // 500000 bytes in 2 s = 2000 kbps; 60 frames in 2 s = 30 fps.
    expect(stats.kbps, 2000);
    expect(stats.fps, 30);
    expect(stats.packetsLost, 3);
    expect(stats.jitterMs, 12);
    expect(stats.decoder, 'MediaCodecVideoDecoder');
    expect(stats.targetKbps, 4000);
  });

  test('a new stream drops the old baseline', () {
    final DebugStats stats = DebugStats()
      ..applyFrame(
        profile: StreamProfile.standard,
        width: 576,
        height: 1280,
        epoch: 1,
        streamId: 'stream-1',
      )
      ..applyInbound(
        const InboundVideoSample(
          bytesReceived: 9000000,
          framesDecoded: 900,
          packetsLost: 0,
          jitterSeconds: 0,
          decoder: '',
        ),
        atMs: 1000,
      )
      ..applyFrame(
        profile: StreamProfile.smooth,
        width: 432,
        height: 960,
        epoch: 1,
        streamId: 'stream-2',
      )
      ..applyInbound(
        const InboundVideoSample(
          bytesReceived: 250000,
          framesDecoded: 30,
          packetsLost: 0,
          jitterSeconds: 0,
          decoder: '',
        ),
        atMs: 3000,
      );
    // Counters restarted on stream-2; no negative rate from stream-1's totals.
    expect(stats.kbps, 0);
    expect(stats.fps, 0);
    expect(stats.targetKbps, 2000);
  });

  test('a ping stamped with the real clock encodes and measures RTT', () {
    // LAN 2026-09-26: epoch milliseconds overflow the u32 clientTs, the
    // encoder threw, and no PING ever left the App.
    final int sentAt = DateTime.utc(2026, 9, 26, 8, 18).millisecondsSinceEpoch;
    final RttProbe probe = RttProbe();
    final Ping ping = probe.ping(clientTs: sentAt);
    expect(() => encode(ping), returnsNormally);
    final Pong pong = Pong(seq: ping.seq, clientTs: ping.clientTs);
    expect(probe.rtt(pong, nowMs: sentAt + 37), 37);
  });

  test('RTT survives the low 32 bits wrapping between ping and pong', () {
    const int beforeWrap = 0x1FFFFFFF0; // low 32 bits = 0xFFFFFFF0
    final RttProbe probe = RttProbe();
    final Ping ping = probe.ping(clientTs: beforeWrap);
    expect(ping.clientTs, 0xFFFFFFF0);
    final Pong pong = Pong(seq: ping.seq, clientTs: ping.clientTs);
    expect(probe.rtt(pong, nowMs: beforeWrap + 40), 40);
  });
}
