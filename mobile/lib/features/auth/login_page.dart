import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/core/theme/brand_mark.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/ui/page_header.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/core/ui/sheet.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/auth/password_rules.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class LoginPage extends ConsumerStatefulWidget {
  const LoginPage({super.key});

  @override
  ConsumerState<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends ConsumerState<LoginPage> {
  late final TextEditingController _baseUrl;
  late final TextEditingController _username;
  late final TextEditingController _password;
  late final TextEditingController _next;
  late final TextEditingController _confirm;
  bool _revealPassword = false;

  @override
  void initState() {
    super.initState();
    _baseUrl = TextEditingController(text: defaultPlatformBaseUrl);
    _username = TextEditingController();
    _password = TextEditingController();
    _next = TextEditingController();
    _confirm = TextEditingController();
    _username.addListener(_rebuild);
    _password.addListener(_rebuild);
    _next.addListener(_rebuild);
    _confirm.addListener(_rebuild);
  }

  @override
  void dispose() {
    _username.removeListener(_rebuild);
    _password.removeListener(_rebuild);
    _next.removeListener(_rebuild);
    _confirm.removeListener(_rebuild);
    _baseUrl.dispose();
    _username.dispose();
    _password.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  void _rebuild() {
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final AuthSnapshot? auth = ref.watch(authControllerProvider).asData?.value;
    final ServerProfile? profile = ref
        .watch(activeServerProfileProvider)
        .asData
        ?.value;
    final bool submitting = auth?.submitting ?? false;
    final bool changePassword = auth?.passwordChangeRequired ?? false;
    final String? ruleError = changePassword
        ? passwordChangeError(
            l10n,
            current: _password.text,
            next: _next.text,
            confirm: _confirm.text,
          )
        : null;
    final bool canSubmit =
        !submitting &&
        (changePassword ||
            (_username.text.trim().isNotEmpty && _password.text.isNotEmpty)) &&
        (!changePassword ||
            passwordChangeReady(
              current: _password.text,
              next: _next.text,
              confirm: _confirm.text,
            ));
    final String? error = ruleError ?? _errorText(l10n, auth);
    final double keyboard = MediaQuery.viewInsetsOf(context).bottom;
    return Scaffold(
      backgroundColor: palette.bg,
      resizeToAvoidBottomInset: false,
      body: SafeArea(
        child: LayoutBuilder(
          builder: (BuildContext context, BoxConstraints constraints) {
            return SingleChildScrollView(
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.manual,
              padding: EdgeInsets.fromLTRB(
                RcSpace.x6,
                RcSpace.x2,
                RcSpace.x6,
                RcSpace.x4 + keyboard,
              ),
              child: ConstrainedBox(
                constraints: BoxConstraints(
                  minHeight: constraints.maxHeight > keyboard
                      ? constraints.maxHeight - keyboard - RcSpace.x6
                      : 0,
                ),
                child: IntrinsicHeight(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Transform.translate(
                        offset: const Offset(-RcSpace.x3, 0),
                        child: RcIconButton(
                          key: const Key('login-back'),
                          icon: Icons.chevron_left,
                          size: 26,
                          label: MaterialLocalizations.of(context)
                              .backButtonTooltip,
                          onPressed: submitting
                              ? null
                              : () => context.go('/welcome'),
                        ),
                      ),
                      const SizedBox(height: RcSpace.x3),
                      if (profile != null)
                        _ServerChip(
                          profile: profile,
                          onTap: submitting
                              ? null
                              : () => _otherServer(context),
                        ),
                      const SizedBox(height: RcSpace.x5),
                      Text(
                        changePassword ? l10n.setNewPassword : l10n.loginTitle,
                        style: RcType.display.copyWith(
                          color: palette.textPrimary,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(height: RcSpace.x1),
                      Text(
                        changePassword
                            ? l10n.firstLoginPassword
                            : l10n.loginSubtitle,
                        style: RcType.body.copyWith(
                          color: palette.textSecondary,
                        ),
                      ),
                      const SizedBox(height: RcSpace.x6),
                      if (changePassword) ...<Widget>[
                        _LoginField(
                          fieldKey: const ValueKey<String>(
                            'login-new-password',
                          ),
                          controller: _next,
                          enabled: !submitting,
                          label: l10n.newPassword,
                          obscureText: true,
                        ),
                        const SizedBox(height: RcSpace.x4),
                        _LoginField(
                          fieldKey: const ValueKey<String>(
                            'login-confirm-password',
                          ),
                          controller: _confirm,
                          enabled: !submitting,
                          label: l10n.confirmPassword,
                          obscureText: true,
                        ),
                      ] else ...<Widget>[
                        if (profile == null) ...<Widget>[
                          _LoginField(
                            fieldKey: const ValueKey<String>('login-base-url'),
                            controller: _baseUrl,
                            enabled: !submitting,
                            label: l10n.loginPlatformAddress,
                            keyboardType: TextInputType.url,
                            suffix: TextButton(
                              onPressed: submitting
                                  ? null
                                  : () {
                                      _baseUrl.text = defaultPlatformBaseUrl;
                                    },
                              style: TextButton.styleFrom(
                                minimumSize: const Size(44, 44),
                              ),
                              child: Text(l10n.loginRestoreDefault),
                            ),
                          ),
                          const SizedBox(height: RcSpace.x4),
                        ],
                        _LoginField(
                          fieldKey: const ValueKey<String>('login-username'),
                          controller: _username,
                          enabled: !submitting,
                          label: l10n.loginUsername,
                          textInputAction: TextInputAction.next,
                        ),
                        const SizedBox(height: RcSpace.x4),
                        _LoginField(
                          fieldKey: const ValueKey<String>('login-password'),
                          controller: _password,
                          enabled: !submitting,
                          label: l10n.loginPassword,
                          obscureText: !_revealPassword,
                          suffixIcon: IconButton(
                            tooltip: _revealPassword
                                ? l10n.loginHidePassword
                                : l10n.loginShowPassword,
                            onPressed: submitting
                                ? null
                                : () {
                                    setState(() {
                                      _revealPassword = !_revealPassword;
                                    });
                                  },
                            icon: Icon(
                              _revealPassword
                                  ? Icons.visibility_off_outlined
                                  : Icons.visibility_outlined,
                              color: palette.textTertiary,
                            ),
                          ),
                        ),
                      ],
                      const Spacer(),
                      const SizedBox(height: RcSpace.x6),
                      if (error != null)
                        Padding(
                          padding: const EdgeInsets.only(bottom: RcSpace.x3),
                          child: Text(
                            error,
                            style: RcType.label.copyWith(color: palette.danger),
                          ),
                        ),
                      RcPrimaryButton(
                        key: const ValueKey<String>('login-submit'),
                        label: l10n.loginSubmit,
                        loading: submitting,
                        onPressed: canSubmit ? () => _submit(profile) : null,
                      ),
                      const SizedBox(height: RcSpace.x4),
                      Center(
                        child: Text(
                          l10n.loginForgot,
                          textAlign: TextAlign.center,
                          style: RcType.caption.copyWith(
                            color: palette.textTertiary,
                            fontSize: 13,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }

  Future<void> _otherServer(BuildContext context) async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final String? next = await showRcSheet<String>(
      context: context,
      title: l10n.loginOtherServer,
      builder: (BuildContext sheetContext) {
        return Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            ListTileRow(
              key: const Key('login-scan'),
              leading: const Icon(Icons.qr_code_scanner),
              title: l10n.scanPair,
              onTap: () => Navigator.of(sheetContext).pop('/scan'),
            ),
            ListTileRow(
              leading: const Icon(Icons.dns_outlined),
              title: l10n.addServerManually,
              onTap: () => Navigator.of(sheetContext).pop('/add-server'),
            ),
          ],
        );
      },
    );
    if (next == null || !context.mounted) return;
    context.go(next);
  }

  String? _errorText(AppLocalizations l10n, AuthSnapshot? auth) {
    if (auth == null) return null;
    if (auth.addressInvalid) return l10n.loginAddressInvalid;
    return auth.errorMessage;
  }

  void _submit(ServerProfile? profile) {
    unawaited(
      ref
          .read(authControllerProvider.notifier)
          .login(
            baseUrl: profile?.origin.toString() ?? _baseUrl.text,
            username: _username.text,
            password: _password.text,
            newPassword:
                (ref
                        .read(authControllerProvider)
                        .asData
                        ?.value
                        .passwordChangeRequired ??
                    false)
                ? _next.text
                : null,
          ),
    );
  }
}

class _LoginField extends StatefulWidget {
  const _LoginField({
    required this.fieldKey,
    required this.controller,
    required this.enabled,
    required this.label,
    this.keyboardType = TextInputType.text,
    this.textInputAction,
    this.obscureText = false,
    this.suffix,
    this.suffixIcon,
  });

  final Key fieldKey;
  final TextEditingController controller;
  final bool enabled;
  final String label;
  final TextInputType keyboardType;
  final TextInputAction? textInputAction;
  final bool obscureText;
  final Widget? suffix;
  final Widget? suffixIcon;

  @override
  State<_LoginField> createState() => _LoginFieldState();
}

class _LoginFieldState extends State<_LoginField> {
  static const String _viewType = 'cloud.redroid.mobile/login-field';

  final FocusNode _focus = FocusNode();
  MethodChannel? _channel;
  bool _focused = false;
  bool _fromNative = false;

  bool get _useNativeField => defaultTargetPlatform == TargetPlatform.iOS;

  @override
  void initState() {
    super.initState();
    widget.controller.addListener(_pushText);
  }

  @override
  void didUpdateWidget(_LoginField oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.obscureText != widget.obscureText) {
      _channel?.invokeMethod<void>('setObscure', widget.obscureText);
    }
    if (oldWidget.enabled != widget.enabled) {
      _channel?.invokeMethod<void>('setEnabled', widget.enabled);
    }
  }

  @override
  void dispose() {
    widget.controller.removeListener(_pushText);
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!_useNativeField) {
      final RcPalette palette = RcPalette.of(context);
      OutlineInputBorder outline(Color color, [double width = 1]) =>
          OutlineInputBorder(
            borderRadius: BorderRadius.circular(RcRadius.md),
            borderSide: BorderSide(color: color, width: width),
          );
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Text(
            widget.label,
            style: RcType.label.copyWith(color: palette.textSecondary),
          ),
          const SizedBox(height: 6),
          TextField(
            key: widget.fieldKey,
            controller: widget.controller,
            enabled: widget.enabled,
            focusNode: _focus,
            keyboardType: widget.keyboardType,
            textInputAction: widget.textInputAction,
            obscureText: widget.obscureText,
            autocorrect: false,
            enableSuggestions: false,
            spellCheckConfiguration: SpellCheckConfiguration.disabled(),
            smartDashesType: SmartDashesType.disabled,
            smartQuotesType: SmartQuotesType.disabled,
            style: RcType.body.copyWith(
              color: palette.textPrimary,
              fontSize: 16,
            ),
            decoration: InputDecoration(
              filled: true,
              fillColor: palette.surface,
              suffix: widget.suffix,
              suffixIcon: widget.suffixIcon,
              contentPadding: const EdgeInsets.symmetric(
                horizontal: RcSpace.x4,
                vertical: 14,
              ),
              border: outline(palette.border),
              enabledBorder: outline(palette.border),
              disabledBorder: outline(palette.border),
              focusedBorder: outline(palette.primary, 1.5),
            ),
          ),
        ],
      );
    }
    final Color border = _focused
        ? Theme.of(context).colorScheme.primary
        : Theme.of(context).colorScheme.outline;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Text(
          widget.label,
          style: TextStyle(
            color: _focused
                ? Theme.of(context).colorScheme.primary
                : Theme.of(context).colorScheme.onSurfaceVariant,
            fontSize: 13,
          ),
        ),
        const SizedBox(height: RcSpace.xs),
        Row(
          children: <Widget>[
            Expanded(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  border: Border.all(color: border),
                  borderRadius: BorderRadius.circular(RcRadius.md),
                ),
                child: SizedBox(
                  height: 48,
                  child: UiKitView(
                    key: widget.fieldKey,
                    viewType: _viewType,
                    creationParams: <String, Object?>{
                      'text': widget.controller.text,
                      'obscure': widget.obscureText,
                      'enabled': widget.enabled,
                      'keyboard': widget.keyboardType == TextInputType.url
                          ? 'url'
                          : 'text',
                      'action': widget.textInputAction == TextInputAction.next
                          ? 'next'
                          : 'done',
                    },
                    creationParamsCodec: const StandardMessageCodec(),
                    onPlatformViewCreated: _attach,
                  ),
                ),
              ),
            ),
            if (widget.suffix != null) widget.suffix!,
            if (widget.suffixIcon != null) widget.suffixIcon!,
          ],
        ),
      ],
    );
  }

  void _attach(int id) {
    final MethodChannel channel = MethodChannel('$_viewType/$id');
    _channel = channel;
    channel.setMethodCallHandler((MethodCall call) async {
      if (!mounted) return;
      if (call.method == 'text') {
        final String value = call.arguments is String
            ? call.arguments as String
            : '';
        if (value == widget.controller.text) return;
        _fromNative = true;
        widget.controller.text = value;
        _fromNative = false;
        setState(() {});
      } else if (call.method == 'focus') {
        setState(() => _focused = call.arguments == true);
      }
    });
  }

  void _pushText() {
    if (_fromNative || _channel == null) return;
    _channel!.invokeMethod<void>('setText', widget.controller.text);
  }
}

class BootPage extends StatelessWidget {
  const BootPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(child: Text(AppLocalizations.of(context).devicesRestoring)),
    );
  }
}

class _ServerChip extends ConsumerWidget {
  const _ServerChip({required this.profile, required this.onTap});

  final ServerProfile profile;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final RcPalette palette = RcPalette.of(context);
    final AppLocalizations l10n = AppLocalizations.of(context);
    return Material(
      color: palette.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(RcRadius.pill),
        side: BorderSide(color: palette.border),
      ),
      child: InkWell(
        key: const Key('login-server-chip'),
        customBorder: const StadiumBorder(),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(6, 6, RcSpace.x3, 6),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              const BrandMark(size: 28),
              const SizedBox(width: RcSpace.x2),
              Text(
                brandProductName(ref, l10n),
                style: RcType.label.copyWith(
                  color: palette.textPrimary,
                  fontSize: 14,
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(width: RcSpace.x2),
              Flexible(
                child: Text(
                  profile.origin.host,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: RcType.caption.copyWith(color: palette.textTertiary),
                ),
              ),
              const SizedBox(width: RcSpace.x1),
              Icon(Icons.expand_more, size: 18, color: palette.textSecondary),
            ],
          ),
        ),
      ),
    );
  }
}
