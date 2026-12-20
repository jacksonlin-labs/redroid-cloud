import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/stream/auto_quality.dart';
import 'package:redroid_mobile/features/stream/stream_profile.dart';

void main() {
  test('high drops after three bad windows and standard drops further', () {
    final DateTime start = DateTime.utc(2026, 9, 26, 12);
    expect(
      _after(
        StreamProfile.high,
        const QualityWindow(lossPct: 3.1, rttMs: 10, fps: 30),
        3,
        start,
      ),
      StreamProfile.standard,
    );
    expect(
      _after(
        StreamProfile.high,
        const QualityWindow(lossPct: 0, rttMs: 121, fps: 30),
        3,
        start,
      ),
      StreamProfile.standard,
    );
    expect(
      _after(
        StreamProfile.high,
        const QualityWindow(lossPct: 0, rttMs: 10, fps: 19),
        3,
        start,
      ),
      StreamProfile.standard,
    );
    expect(
      _after(
        StreamProfile.standard,
        const QualityWindow(lossPct: 5.1, rttMs: 10, fps: 30),
        3,
        start,
      ),
      StreamProfile.smooth,
    );
    expect(
      _after(
        StreamProfile.standard,
        const QualityWindow(lossPct: 0, rttMs: 181, fps: 30),
        3,
        start,
      ),
      StreamProfile.smooth,
    );
    expect(
      _after(
        StreamProfile.standard,
        const QualityWindow(lossPct: 0, rttMs: 10, fps: 17),
        3,
        start,
      ),
      StreamProfile.smooth,
    );
  });

  test('standard and smooth rise after fifteen calm windows', () {
    final DateTime start = DateTime.utc(2026, 9, 26, 12);
    expect(
      _after(
        StreamProfile.standard,
        const QualityWindow(lossPct: 0.5, rttMs: 40, fps: 28),
        15,
        start,
      ),
      StreamProfile.high,
    );
    expect(
      _after(
        StreamProfile.smooth,
        const QualityWindow(lossPct: 0.5, rttMs: 70, fps: 27),
        15,
        start,
      ),
      StreamProfile.standard,
    );
    expect(
      _after(
        StreamProfile.high,
        const QualityWindow(lossPct: 0, rttMs: 10, fps: 30),
        15,
        start,
      ),
      StreamProfile.high,
    );
  });

  test('a switch cools down for ten seconds', () {
    final AutoQuality auto = AutoQuality(profile: StreamProfile.high);
    final DateTime start = DateTime.utc(2026, 9, 26, 12);
    const QualityWindow bad = QualityWindow(lossPct: 9, rttMs: 10, fps: 30);
    for (int i = 0; i < 3; i++) {
      auto.consider(bad, start.add(Duration(seconds: i)));
    }
    expect(auto.profile, StreamProfile.standard);
    for (int i = 0; i < 3; i++) {
      auto.consider(bad, start.add(Duration(seconds: 4 + i)));
    }
    expect(auto.profile, StreamProfile.standard);
    for (int i = 0; i < 3; i++) {
      auto.consider(
        bad,
        start.add(const Duration(seconds: 12)).add(Duration(seconds: i)),
      );
    }
    expect(auto.profile, StreamProfile.smooth);
  });

  test('a manual profile leaves automatic', () {
    final AutoQuality auto = AutoQuality(profile: StreamProfile.high);
    auto.selectManual(StreamProfile.smooth);
    final DateTime start = DateTime.utc(2026, 9, 26, 12);
    for (int i = 0; i < 5; i++) {
      auto.consider(
        const QualityWindow(lossPct: 0, rttMs: 10, fps: 30),
        start.add(Duration(seconds: i)),
      );
    }
    expect(auto.automatic, isFalse);
    expect(auto.profile, StreamProfile.smooth);
  });
}

StreamProfile _after(
  StreamProfile start,
  QualityWindow window,
  int times,
  DateTime at,
) {
  final AutoQuality auto = AutoQuality(profile: start);
  StreamProfile profile = start;
  for (int i = 0; i < times; i++) {
    profile = auto.consider(window, at.add(Duration(seconds: i)));
  }
  return profile;
}
