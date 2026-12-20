import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/server/pair_uri.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/tls/bootstrap_pin.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/onboarding/pending_pair.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

enum _ConnectPhase { verify, login, done, failed }

class ConnectServerPage extends ConsumerStatefulWidget {
  const ConnectServerPage({super.key});

  @override
  ConsumerState<ConnectServerPage> createState() => _ConnectServerPageState();
}

class _ConnectServerPageState extends ConsumerState<ConnectServerPage> {
  _ConnectPhase _phase = _ConnectPhase.verify;
  String? _error;
  String? _product;
  String? _origin;

  @override
  void initState() {
    super.initState();
    unawaited(_run());
  }

  Future<void> _run() async {
    final PairUri? pair = ref.read(pendingPairProvider);
    final AppLocalizations l10n = AppLocalizations.of(context);
    if (pair == null) {
      setState(() {
        _phase = _ConnectPhase.failed;
        _error = l10n.qrMalformed;
      });
      return;
    }
    setState(() {
      _product = pair.productName;
      _origin = pair.origin.toString();
    });
    try {
      await bootstrapTrust(
        origin: pair.origin,
        anchorSha256: pair.anchorSha256,
        serverSha256: pair.serverSha256,
        store: ref.read(secureStoreProvider),
        displayName: pair.productName,
      );
      if (!mounted) return;
      ref.invalidate(mobileConfigProvider);
      setState(() => _phase = _ConnectPhase.login);
      await Future<void>.delayed(const Duration(milliseconds: 800));
      if (!mounted) return;
      await ref
          .read(authControllerProvider.notifier)
          .signInWithPair(origin: pair.origin, code: pair.code);
      if (!mounted) return;
      setState(() => _phase = _ConnectPhase.done);
      await Future<void>.delayed(const Duration(milliseconds: 800));
      if (!mounted) return;
      ref.read(pendingPairProvider.notifier).clear();
      context.go('/devices');
    } on TrustFingerprintMismatch catch (error) {
      if (!mounted) return;
      setState(() {
        _phase = _ConnectPhase.failed;
        _error = error.message;
      });
    } on ApiCallException catch (error) {
      if (!mounted) return;
      setState(() {
        _phase = _ConnectPhase.failed;
        _error = error.message;
      });
    } on FormatException {
      if (!mounted) return;
      setState(() {
        _phase = _ConnectPhase.failed;
        _error = AppLocalizations.of(context).apiBadResponse;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _phase = _ConnectPhase.failed;
        _error = AppLocalizations.of(context).apiUnreachable;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    return Scaffold(
      backgroundColor: RcPalette.streamCanvas,
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(RcSpace.xl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              _Step(label: l10n.connectVerify, phase: _phase, index: 0),
              _Step(label: l10n.connectLogin, phase: _phase, index: 1),
              _Step(label: l10n.connectDone, phase: _phase, index: 2),
              if (_phase == _ConnectPhase.done && _product != null) ...<Widget>[
                const SizedBox(height: RcSpace.lg),
                Text(
                  _product!,
                  style: RcType.titleL.copyWith(
                    color: RcPalette.streamOnOverlay,
                  ),
                ),
                Text(
                  _origin ?? '',
                  style: RcType.body.copyWith(color: RcPalette.streamOnOverlay),
                ),
              ],
              if (_error != null) ...<Widget>[
                const SizedBox(height: RcSpace.lg),
                Text(
                  _error!,
                  textAlign: TextAlign.center,
                  style: TextStyle(color: palette.danger),
                ),
                const SizedBox(height: RcSpace.lg),
                RcPrimaryButton(
                  label: l10n.rescan,
                  onPressed: () => context.go('/scan'),
                ),
                const SizedBox(height: RcSpace.x2),
                RcSecondaryButton(
                  label: l10n.goBack,
                  onPressed: () => context.go('/welcome'),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _Step extends StatelessWidget {
  const _Step({required this.label, required this.phase, required this.index});

  final String label;
  final _ConnectPhase phase;
  final int index;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final int current = switch (phase) {
      _ConnectPhase.verify => 0,
      _ConnectPhase.login => 1,
      _ConnectPhase.done => 3,
      _ConnectPhase.failed => index,
    };
    final Widget icon;
    if (phase == _ConnectPhase.failed && index == current) {
      icon = Icon(Icons.close, color: palette.danger);
    } else if (index < current) {
      icon = Icon(Icons.check, color: palette.success);
    } else if (index == current) {
      icon = SizedBox(
        width: 18,
        height: 18,
        child: CircularProgressIndicator(
          strokeWidth: 2,
          color: palette.primary,
        ),
      );
    } else {
      icon = Icon(Icons.circle_outlined, color: RcPalette.streamOnOverlay);
    }
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: RcSpace.x2),
      child: Row(
        children: <Widget>[
          icon,
          const SizedBox(width: RcSpace.md),
          Text(
            label,
            style: RcType.titleM.copyWith(color: RcPalette.streamOnOverlay),
          ),
        ],
      ),
    );
  }
}
