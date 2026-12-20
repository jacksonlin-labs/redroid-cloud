import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/security/app_lock.dart';
import 'package:redroid_mobile/core/security/biometric.dart';
import 'package:redroid_mobile/core/theme/brand_lockup.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

export 'package:redroid_mobile/core/security/biometric.dart';

/// 02 §5.15: logo, product, "unlock" (the system prompt opens once by
/// itself). After 5 failed checks only "sign out" is left. Whatever goes
/// wrong is said on the page, and signing out is always possible — a phone
/// that cannot show the prompt must not trap its owner.
String? biometricProblem(AppLocalizations l10n, BiometricOutcome outcome) {
  return switch (outcome) {
    BiometricOutcome.passed || BiometricOutcome.canceled => null,
    BiometricOutcome.failed => l10n.lockFailed,
    BiometricOutcome.lockedOut => l10n.lockLockedOut,
    BiometricOutcome.notSetUp => l10n.lockNotSetUp,
    BiometricOutcome.unavailable => l10n.lockUnavailable,
  };
}

class LockPage extends ConsumerStatefulWidget {
  const LockPage({super.key});

  @override
  ConsumerState<LockPage> createState() => _LockPageState();
}

class _LockPageState extends ConsumerState<LockPage> {
  int _failures = 0;
  bool _busy = false;
  String? _problem;

  @override
  void initState() {
    super.initState();
    Future<void>(() => _unlock());
  }

  Future<void> _unlock() async {
    if (_busy || _failures >= 5) return;
    final AppLocalizations l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    final BiometricOutcome outcome = await ref
        .read(biometricAuthProvider)
        .authenticate(l10n.lockReason);
    if (!mounted) return;
    if (outcome == BiometricOutcome.passed) {
      ref.read(appLockProvider.notifier).unlock();
      return;
    }
    setState(() {
      _busy = false;
      if (outcome == BiometricOutcome.failed) _failures += 1;
      _problem = biometricProblem(l10n, outcome);
    });
  }

  Future<void> _signOut() async {
    ref.read(appLockProvider.notifier).unlock();
    await ref.read(authControllerProvider.notifier).logout();
    if (mounted) context.go('/login');
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final bool exhausted = _failures >= 5;
    final String? problem = _problem;
    return Scaffold(
      backgroundColor: palette.bg,
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(RcSpace.x6),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                const BrandLockup(
                  iconSize: 56,
                  gap: RcSpace.x4,
                  titleStyle: RcType.titleM,
                ),
                const SizedBox(height: RcSpace.x6),
                if (problem != null) ...<Widget>[
                  Text(
                    problem,
                    key: const Key('lock-problem'),
                    textAlign: TextAlign.center,
                    style: RcType.body.copyWith(color: palette.danger),
                  ),
                  const SizedBox(height: RcSpace.x4),
                ],
                if (!exhausted)
                  RcPrimaryButton(
                    key: const Key('lock-unlock'),
                    label: l10n.lockUnlock,
                    loading: _busy,
                    onPressed: _busy ? null : _unlock,
                  ),
                const SizedBox(height: RcSpace.x2),
                TextButton(
                  key: const Key('lock-sign-out'),
                  onPressed: _busy ? null : _signOut,
                  child: Text(l10n.devicesLogout),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
