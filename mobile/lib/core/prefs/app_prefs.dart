import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/prefs/profile_prefs.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';

const List<String> profilePrefNames = <String>[
  'appLock',
  'idleLockMinutes',
  'quality',
  'navMode',
  'haptics',
  'language',
  'appearance',
  'deviceView',
];

String prefProfileId(String? profileId) {
  if (profileId == null || profileId.isEmpty) return 'local';
  return profileId;
}

class ThemeChoice extends Notifier<ThemeMode> {
  @override
  ThemeMode build() => ThemeMode.system;

  void select(ThemeMode mode) => state = mode;
}

final NotifierProvider<ThemeChoice, ThemeMode> themeChoiceProvider =
    NotifierProvider<ThemeChoice, ThemeMode>(ThemeChoice.new);

class LocaleChoice extends Notifier<Locale?> {
  @override
  Locale? build() => null;

  void select(Locale? locale) => state = locale;
}

final NotifierProvider<LocaleChoice, Locale?> localeChoiceProvider =
    NotifierProvider<LocaleChoice, Locale?>(LocaleChoice.new);

class HapticsChoice extends Notifier<bool> {
  @override
  bool build() => true;

  void select(bool enabled) {
    RcFeedback.hapticsEnabled = enabled;
    state = enabled;
  }
}

final NotifierProvider<HapticsChoice, bool> hapticsChoiceProvider =
    NotifierProvider<HapticsChoice, bool>(HapticsChoice.new);

final Provider<bool> crashPendingProvider = Provider<bool>((Ref ref) => false);

ProfilePrefs readProfilePrefs(Ref ref) {
  return ProfilePrefs(ref.read(secureStoreProvider));
}

Locale? localeForPref(String? value) {
  if (value == 'zh') return const Locale('zh');
  if (value == 'en') return const Locale('en');
  return null;
}

ThemeMode themeForPref(String? value) {
  if (value == 'light') return ThemeMode.light;
  if (value == 'dark') return ThemeMode.dark;
  return ThemeMode.system;
}
