import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/stream/stream_profile.dart';

void main() {
  test('the three profiles match 03 section 3', () {
    expect(streamProfileSpec(StreamProfile.smooth).maxSize, 960);
    expect(streamProfileSpec(StreamProfile.smooth).bitRate, 2000000);
    expect(streamProfileSpec(StreamProfile.smooth).maxFps, 30);
    expect(streamProfileSpec(StreamProfile.standard).maxSize, 1280);
    expect(streamProfileSpec(StreamProfile.standard).bitRate, 4000000);
    expect(streamProfileSpec(StreamProfile.high).maxSize, 1920);
    expect(streamProfileSpec(StreamProfile.high).bitRate, 8000000);
    expect(streamProfileSpec(StreamProfile.high).maxFps, 30);
  });

  test('profile names are the wire values and standard is the default', () {
    expect(StreamProfile.smooth.wire, 'smooth');
    expect(StreamProfile.standard.wire, 'standard');
    expect(StreamProfile.high.wire, 'high');
    expect(StreamProfile.standard, defaultStreamProfile);
  });
}
