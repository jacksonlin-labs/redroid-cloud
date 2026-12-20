import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/features/auth/password_rules.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class PasswordPage extends ConsumerStatefulWidget {
  const PasswordPage({super.key});

  @override
  ConsumerState<PasswordPage> createState() => _PasswordPageState();
}

class _PasswordPageState extends ConsumerState<PasswordPage> {
  final TextEditingController _current = TextEditingController();
  final TextEditingController _next = TextEditingController();
  final TextEditingController _confirm = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      final response = await ref
          .read(sessionClientProvider)
          .send(
            method: 'POST',
            path: '/api/v1/auth/change-password',
            jsonBody: <String, Object?>{
              'currentPassword': _current.text,
              'newPassword': _next.text,
            },
          );
      if (!mounted) return;
      if (response.statusCode == 200 || response.statusCode == 204) {
        showRcToast(context, l10n.mePasswordChanged, success: true);
        return;
      }
      throw exceptionForResponse(l10n, response);
    } on ApiCallException catch (error) {
      if (!mounted) return;
      showRcToast(context, error.message, success: false);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool ready = passwordChangeReady(
      current: _current.text,
      next: _next.text,
      confirm: _confirm.text,
    );
    final String? error = passwordChangeError(
      l10n,
      current: _current.text,
      next: _next.text,
      confirm: _confirm.text,
    );
    return Scaffold(
      appBar: AppBar(title: Text(l10n.meChangePassword)),
      body: ListView(
        padding: const EdgeInsets.all(RcSpace.x4),
        children: <Widget>[
          TextField(
            controller: _current,
            obscureText: true,
            decoration: InputDecoration(labelText: l10n.loginPassword),
            onChanged: (_) => setState(() {}),
          ),
          TextField(
            controller: _next,
            obscureText: true,
            decoration: InputDecoration(labelText: l10n.newPassword),
            onChanged: (_) => setState(() {}),
          ),
          TextField(
            controller: _confirm,
            obscureText: true,
            decoration: InputDecoration(labelText: l10n.confirmPassword),
            onChanged: (_) => setState(() {}),
          ),
          if (error != null) Text(error),
          const SizedBox(height: RcSpace.x4),
          RcPrimaryButton(
            label: l10n.loginSubmit,
            onPressed: !_busy && ready ? _submit : null,
          ),
        ],
      ),
    );
  }
}
