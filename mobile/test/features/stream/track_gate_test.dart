import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/stream/track_gate.dart';

// The shape of the gateway's (pion) answer: video and audio it sends, and the
// input data channel. CRLF, as SDP is on the wire.
const String _answer =
    'v=0\r\n'
    'o=- 1 2 IN IP4 0.0.0.0\r\n'
    's=-\r\n'
    't=0 0\r\n'
    'a=group:BUNDLE 0 1 2\r\n'
    'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'
    'a=mid:0\r\n'
    'a=rtpmap:96 H264/90000\r\n'
    'a=sendonly\r\n'
    'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n'
    'a=mid:1\r\n'
    'a=rtpmap:111 opus/48000/2\r\n'
    'a=sendonly\r\n'
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
    'a=mid:2\r\n'
    'a=sctp-port:5000\r\n';

void main() {
  test('counts the media sections the answerer sends', () {
    expect(sendingMediaSections(_answer), 2);
    // A gateway without audio answers that section inactive.
    expect(
      sendingMediaSections(
        _answer.replaceFirst(
          'a=rtpmap:111 opus/48000/2\r\na=sendonly',
          'a=rtpmap:111 opus/48000/2\r\na=inactive',
        ),
      ),
      1,
    );
    // Port 0 rejects a section; no direction attribute means sendrecv.
    expect(
      sendingMediaSections(
        'm=video 0 UDP/TLS/RTP/SAVPF 96\na=sendonly\nm=audio 9 RTP/AVP 0\n',
      ),
      1,
    );
    expect(sendingMediaSections(''), 0);
  });

  test('holds every track until the last expected one, then releases all', () {
    final TrackGate<String> gate = TrackGate<String>()..expect(2);

    expect(gate.arrive('video'), isEmpty);
    expect(gate.isOpen, isFalse);
    expect(gate.arrive('audio'), <String>['video', 'audio']);
    expect(gate.isOpen, isTrue);
    // A later track (a renegotiation) runs at once.
    expect(gate.arrive('late'), <String>['late']);
  });

  test('never holds a track when the answer says nothing will come', () {
    final TrackGate<String> none = TrackGate<String>()..expect(0);
    expect(none.isOpen, isTrue);
    expect(none.arrive('video'), <String>['video']);

    // No answer seen yet (expect not called): behave as before the gate.
    final TrackGate<String> unset = TrackGate<String>();
    expect(unset.arrive('video'), <String>['video']);
  });
}
