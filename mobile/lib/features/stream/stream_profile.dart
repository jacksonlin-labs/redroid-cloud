enum StreamProfile { smooth, standard, high }

const StreamProfile defaultStreamProfile = StreamProfile.standard;

extension StreamProfileWire on StreamProfile {
  String get wire => name;
}

class StreamProfileSpec {
  const StreamProfileSpec({
    required this.maxSize,
    required this.bitRate,
    required this.maxFps,
  });

  final int maxSize;
  final int bitRate;
  final int maxFps;
}

StreamProfileSpec streamProfileSpec(StreamProfile profile) {
  switch (profile) {
    case StreamProfile.smooth:
      return const StreamProfileSpec(
        maxSize: 960,
        bitRate: 2000000,
        maxFps: 30,
      );
    case StreamProfile.standard:
      return const StreamProfileSpec(
        maxSize: 1280,
        bitRate: 4000000,
        maxFps: 30,
      );
    case StreamProfile.high:
      return const StreamProfileSpec(
        maxSize: 1920,
        bitRate: 8000000,
        maxFps: 30,
      );
  }
}

/// The "default quality" preference: null for automatic.
StreamProfile? streamProfileForPref(String? value) {
  return switch (value) {
    'smooth' => StreamProfile.smooth,
    'standard' => StreamProfile.standard,
    'high' => StreamProfile.high,
    _ => null,
  };
}
