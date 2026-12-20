/// Holds track work until the last remote track of an answer has arrived.
///
/// flutter_webrtc's Android observer handles each onAddTrack on WebRTC's
/// signaling thread by iterating `peerConnection.getTransceivers()`. The Java
/// SDK disposes the transceivers it returned last time whenever that method is
/// called again, and the plugin calls it on the main thread too, from
/// `getTrackForId` - which is where `setSrcObject(trackId:)` and
/// `track.enabled = ...` end up. Doing either on the first onTrack raced the
/// second track's onAddTrack: a disposed transceiver threw inside the observer
/// and libwebrtc's CHECK_EXCEPTION aborted the App (SIGABRT on
/// signaling_thread, Pixel 5, 2026-09-26 and 2026-09-29).
///
/// All onAddTrack calls of one answer run back to back, and each posts its
/// onTrack only after its loop, so once every sending track has been seen
/// nothing on the signaling thread is left iterating.
class TrackGate<T> {
  int? _expected;
  final List<T> _pending = <T>[];
  bool _open = false;

  /// Whether held work has run; later tracks run at once.
  bool get isOpen => _open;

  /// Sets the number of tracks to wait for, from the answer SDP. Zero or an
  /// unparseable answer opens the gate, so a track is never held forever.
  void expect(int tracks) {
    _expected = tracks;
    if (tracks <= 0) _open = true;
  }

  /// Returns the tracks to handle now: none while more are due, then every
  /// held one in arrival order.
  List<T> arrive(T track) {
    if (_open || _expected == null) {
      return <T>[track];
    }
    _pending.add(track);
    if (_pending.length < _expected!) return <T>[];
    _open = true;
    final List<T> ready = List<T>.of(_pending);
    _pending.clear();
    return ready;
  }
}

/// How many media sections of [sdp] carry media towards us: port not zero and
/// direction sendonly or sendrecv (the default when none is given).
int sendingMediaSections(String sdp) {
  int count = 0;
  bool inSection = false;
  bool active = false;
  bool sends = true;
  void close() {
    if (inSection && active && sends) count++;
  }

  for (final String raw in sdp.split('\n')) {
    final String line = raw.trim();
    if (line.startsWith('m=')) {
      close();
      final List<String> fields = line.substring(2).split(' ');
      inSection = true;
      active =
          fields.length > 1 &&
          fields[1] != '0' &&
          (fields[0] == 'audio' || fields[0] == 'video');
      sends = true;
    } else if (inSection && (line == 'a=recvonly' || line == 'a=inactive')) {
      sends = false;
    }
  }
  close();
  return count;
}
