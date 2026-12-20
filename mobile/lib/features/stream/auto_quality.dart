import 'package:redroid_mobile/features/stream/stream_profile.dart';

class QualityWindow {
  const QualityWindow({
    required this.lossPct,
    required this.rttMs,
    required this.fps,
  });

  final double lossPct;
  final int rttMs;
  final double fps;
}

class AutoQuality {
  AutoQuality({this.profile = StreamProfile.standard});

  StreamProfile profile;
  bool automatic = true;
  DateTime? lastSwitchAt;
  int _downStreak = 0;
  int _upStreak = 0;

  static const Duration cooldown = Duration(seconds: 10);

  void selectManual(StreamProfile next) {
    automatic = false;
    profile = next;
    _downStreak = 0;
    _upStreak = 0;
  }

  void enableAutomatic() {
    automatic = true;
  }

  StreamProfile consider(QualityWindow window, DateTime now) {
    if (!automatic) return profile;
    final DateTime? switched = lastSwitchAt;
    if (switched != null && now.difference(switched) < cooldown) {
      return profile;
    }
    if (_down(profile, window)) {
      _downStreak += 1;
      _upStreak = 0;
      if (_downStreak >= 3) _apply(_stepDown(profile), now);
    } else if (_up(profile, window)) {
      _upStreak += 1;
      _downStreak = 0;
      if (_upStreak >= 15) _apply(_stepUp(profile), now);
    } else {
      _downStreak = 0;
      _upStreak = 0;
    }
    return profile;
  }

  void _apply(StreamProfile? next, DateTime now) {
    if (next == null || next == profile) return;
    profile = next;
    lastSwitchAt = now;
    _downStreak = 0;
    _upStreak = 0;
  }
}

bool _down(StreamProfile profile, QualityWindow window) {
  return switch (profile) {
    StreamProfile.high =>
      window.lossPct > 3 || window.rttMs > 120 || window.fps < 20,
    StreamProfile.standard =>
      window.lossPct > 5 || window.rttMs > 180 || window.fps < 18,
    StreamProfile.smooth => false,
  };
}

bool _up(StreamProfile profile, QualityWindow window) {
  return switch (profile) {
    StreamProfile.high => false,
    StreamProfile.standard =>
      window.lossPct < 1 && window.rttMs < 60 && window.fps >= 27,
    StreamProfile.smooth =>
      window.lossPct < 1 && window.rttMs < 80 && window.fps >= 27,
  };
}

StreamProfile? _stepDown(StreamProfile profile) {
  return switch (profile) {
    StreamProfile.high => StreamProfile.standard,
    StreamProfile.standard => StreamProfile.smooth,
    StreamProfile.smooth => null,
  };
}

StreamProfile? _stepUp(StreamProfile profile) {
  return switch (profile) {
    StreamProfile.smooth => StreamProfile.standard,
    StreamProfile.standard => StreamProfile.high,
    StreamProfile.high => null,
  };
}
