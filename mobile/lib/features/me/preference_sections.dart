import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/prefs/profile_prefs.dart';
import 'package:redroid_mobile/core/security/app_lock.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/core/ui/sheet.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/me/lock_page.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// "Account & security" and "Preferences" (02 §5.13). Values are per server
/// profile; language, appearance and haptics apply immediately.
class PreferenceSections extends ConsumerStatefulWidget {
  const PreferenceSections({this.accountRows = const <Widget>[], super.key});

  /// Rows that go before the lock switches in "Account & security".
  final List<Widget> accountRows;

  @override
  ConsumerState<PreferenceSections> createState() => _PreferenceSectionsState();
}

class _PreferenceSectionsState extends ConsumerState<PreferenceSections> {
  bool _lock = false;
  int _idle = 5;
  String _quality = 'auto';
  String _nav = 'bar';
  bool _haptics = true;
  String _language = '';
  String _appearance = 'system';

  String get _profileId => prefProfileId(ref.read(activeProfileIdProvider));

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    final ProfilePrefs prefs = ProfilePrefs(ref.read(secureStoreProvider));
    final String id = _profileId;
    final String? lock = await prefs.read(id, 'appLock');
    final String? idle = await prefs.read(id, 'idleLockMinutes');
    final String? quality = await prefs.read(id, 'quality');
    final String? nav = await prefs.read(id, 'navMode');
    final String? haptics = await prefs.read(id, 'haptics');
    final String? language = await prefs.read(id, 'language');
    final String? appearance = await prefs.read(id, 'appearance');
    if (!mounted) return;
    setState(() {
      _lock = lock == '1';
      _idle = int.tryParse(idle ?? '') ?? 5;
      _quality = quality ?? 'auto';
      _nav = nav ?? 'bar';
      _haptics = haptics != '0';
      _language = language ?? '';
      _appearance = appearance ?? 'system';
    });
  }

  /// Turning the lock on checks the fingerprint (or PIN) first: saving it
  /// on a phone that cannot show the prompt would lock the owner out.
  Future<void> _setLock(bool on) async {
    if (on) {
      final AppLocalizations l10n = AppLocalizations.of(context);
      final BiometricOutcome outcome = await ref
          .read(biometricAuthProvider)
          .authenticate(l10n.lockReason);
      if (!mounted) return;
      if (outcome != BiometricOutcome.passed) {
        final String? problem = biometricProblem(l10n, outcome);
        if (problem != null) showRcToast(context, problem, success: false);
        return;
      }
    }
    setState(() => _lock = on);
    await _write('appLock', on ? '1' : '0');
  }

  Future<void> _write(String name, String value) {
    return ProfilePrefs(ref.read(secureStoreProvider))
        .write(_profileId, name, value);
  }

  Future<void> _pick<T>({
    required String title,
    required List<(T, String)> options,
    required T selected,
    required void Function(T value) onPicked,
  }) async {
    final T? value = await showChoiceSheet<T>(
      context: context,
      title: title,
      options: options,
      selected: selected,
    );
    if (value == null || !mounted) return;
    onPicked(value);
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final MobilePolicy policy = ref.watch(mobilePolicyProvider);
    final bool forced = policy.requireBiometric;
    final bool idleForced = (policy.idleLockMinutes ?? 0) > 0;
    final List<(String, String)> qualities = <(String, String)>[
      ('auto', l10n.qualityAutomatic),
      ('smooth', l10n.qualitySmooth),
      ('standard', l10n.qualityStandard),
      ('high', l10n.qualityHigh),
    ];
    final List<(String, String)> navs = <(String, String)>[
      ('bar', l10n.meNavBar),
      ('ball', l10n.meNavBall),
      ('immersive', l10n.meNavImmersive),
    ];
    final List<(String, String)> languages = <(String, String)>[
      ('', l10n.meFollowSystem),
      ('zh', l10n.meLanguageChinese),
      ('en', l10n.meLanguageEnglish),
    ];
    final List<(String, String)> appearances = <(String, String)>[
      ('system', l10n.meFollowSystem),
      ('light', l10n.meAppearanceLight),
      ('dark', l10n.meAppearanceDark),
    ];
    String labelOf(List<(String, String)> list, String value) {
      for (final (String key, String label) in list) {
        if (key == value) return label;
      }
      return list.first.$2;
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        RcSectionLabel(l10n.meAccount),
        RcGroupCard(
          children: <Widget>[
            ...widget.accountRows,
            ListTileRow(
              key: const Key('pref-app-lock'),
              leading: const Icon(Icons.fingerprint),
              title: l10n.meAppLock,
              trailing: Switch(
                value: forced || _lock,
                onChanged: forced
                    ? null
                    : (bool value) => unawaited(_setLock(value)),
              ),
            ),
            if (forced || _lock)
              ListTileRow(
                leading: const Icon(Icons.timer_outlined),
                title: l10n.meIdleLock,
                value: l10n.meIdleMinutes(
                  idleForced ? policy.idleLockMinutes! : _idle,
                ),
                onTap: idleForced
                    ? null
                    : () => _pick<int>(
                        title: l10n.meIdleLock,
                        selected: _idle,
                        options: <(int, String)>[
                          for (final int minutes in const <int>[1, 5, 15, 30])
                            (minutes, l10n.meIdleMinutes(minutes)),
                        ],
                        onPicked: (int value) {
                          setState(() => _idle = value);
                          unawaited(_write('idleLockMinutes', '$value'));
                        },
                      ),
              ),
          ],
        ),
        RcSectionLabel(l10n.mePrefs),
        RcGroupCard(
          children: <Widget>[
            ListTileRow(
              leading: const Icon(Icons.tune),
              title: l10n.meQuality,
              value: labelOf(qualities, _quality),
              onTap: () => _pick<String>(
                title: l10n.meQuality,
                selected: _quality,
                options: qualities,
                onPicked: (String value) {
                  setState(() => _quality = value);
                  unawaited(_write('quality', value));
                },
              ),
            ),
            ListTileRow(
              leading: const Icon(Icons.call_to_action_outlined),
              title: l10n.meNavMode,
              value: labelOf(navs, _nav),
              onTap: () => _pick<String>(
                title: l10n.meNavMode,
                selected: _nav,
                options: navs,
                onPicked: (String value) {
                  setState(() => _nav = value);
                  unawaited(_write('navMode', value));
                },
              ),
            ),
            ListTileRow(
              leading: const Icon(Icons.vibration),
              title: l10n.meHaptics,
              trailing: Switch(
                value: _haptics,
                onChanged: (bool value) {
                  setState(() => _haptics = value);
                  ref.read(hapticsChoiceProvider.notifier).select(value);
                  unawaited(_write('haptics', value ? '1' : '0'));
                },
              ),
            ),
            ListTileRow(
              leading: const Icon(Icons.language),
              title: l10n.meLanguage,
              value: labelOf(languages, _language),
              onTap: () => _pick<String>(
                title: l10n.meLanguage,
                selected: _language,
                options: languages,
                onPicked: (String value) {
                  setState(() => _language = value);
                  ref
                      .read(localeChoiceProvider.notifier)
                      .select(localeForPref(value));
                  unawaited(_write('language', value));
                },
              ),
            ),
            ListTileRow(
              leading: const Icon(Icons.contrast),
              title: l10n.meAppearance,
              value: labelOf(appearances, _appearance),
              onTap: () => _pick<String>(
                title: l10n.meAppearance,
                selected: _appearance,
                options: appearances,
                onPicked: (String value) {
                  setState(() => _appearance = value);
                  ref
                      .read(themeChoiceProvider.notifier)
                      .select(themeForPref(value));
                  unawaited(_write('appearance', value));
                },
              ),
            ),
          ],
        ),
      ],
    );
  }
}
