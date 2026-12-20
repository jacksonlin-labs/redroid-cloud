import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/config/mobile_config_provider.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/tls/bootstrap_pin.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/ui/readouts.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class AddServerPage extends ConsumerStatefulWidget {
  const AddServerPage({super.key});

  @override
  ConsumerState<AddServerPage> createState() => _AddServerPageState();
}

class _AddServerPageState extends ConsumerState<AddServerPage> {
  final TextEditingController _address = TextEditingController();
  String? _fingerprint;
  Uri? _origin;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _address.dispose();
    super.dispose();
  }

  Future<void> _next() async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final Uri origin;
    try {
      origin = requireHttpsBase(_address.text);
    } on FormatException {
      setState(() => _error = l10n.loginAddressInvalid);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final String fingerprint = await probeServerSha256(origin);
      if (!mounted) return;
      setState(() {
        _origin = origin;
        _fingerprint = fingerprint;
        _busy = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = l10n.apiUnreachable;
      });
    }
  }

  Future<void> _confirm() async {
    final Uri? origin = _origin;
    final String? fingerprint = _fingerprint;
    if (origin == null || fingerprint == null) return;
    setState(() => _busy = true);
    try {
      await bootstrapTrust(
        origin: origin,
        anchorSha256: null,
        serverSha256: fingerprint,
        store: ref.read(secureStoreProvider),
        displayName: defaultProfileName,
        acceptReportedAnchor: true,
      );
      if (!mounted) return;
      // Branding and policy belong to the server just added.
      ref.invalidate(mobileConfigProvider);
      context.go('/login');
    } on TrustFingerprintMismatch catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = error.message;
      });
    } on FormatException {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = AppLocalizations.of(context).apiBadResponse;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = AppLocalizations.of(context).apiUnreachable;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final String? fingerprint = _fingerprint;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.addServerManually)),
      body: Padding(
        padding: const EdgeInsets.all(RcSpace.lg),
        child: fingerprint == null
            ? Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: <Widget>[
                  TextField(
                    key: const ValueKey<String>('add-server-address'),
                    controller: _address,
                    keyboardType: TextInputType.url,
                    decoration: InputDecoration(
                      labelText: l10n.loginPlatformAddress,
                      hintText: 'https://cloud.example.com',
                    ),
                  ),
                  if (_error != null) ...<Widget>[
                    const SizedBox(height: RcSpace.md),
                    Text(
                      _error!,
                      style: TextStyle(color: RcPalette.of(context).danger),
                    ),
                  ],
                  const SizedBox(height: RcSpace.lg),
                  RcPrimaryButton(
                    label: l10n.nextStep,
                    loading: _busy,
                    onPressed: _busy ? null : _next,
                  ),
                ],
              )
            : Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: <Widget>[
                  Text(l10n.fingerprintTitle, style: RcType.titleL),
                  const SizedBox(height: RcSpace.x2),
                  Text(l10n.fingerprintBody, style: RcType.body),
                  const SizedBox(height: RcSpace.lg),
                  FingerprintGrid(hex: fingerprint),
                  if (_error != null) ...<Widget>[
                    const SizedBox(height: RcSpace.md),
                    Text(
                      _error!,
                      style: TextStyle(color: RcPalette.of(context).danger),
                    ),
                  ],
                  const Spacer(),
                  RcPrimaryButton(
                    label: l10n.fingerprintMatch,
                    loading: _busy,
                    onPressed: _busy ? null : _confirm,
                  ),
                  const SizedBox(height: RcSpace.x2),
                  RcSecondaryButton(
                    label: l10n.fingerprintReject,
                    onPressed: _busy
                        ? null
                        : () {
                            setState(() {
                              _fingerprint = null;
                              _origin = null;
                              _address.clear();
                            });
                          },
                  ),
                ],
              ),
      ),
    );
  }
}
