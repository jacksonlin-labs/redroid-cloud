import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/core/theme/brand_mark.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/page_header.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/features/auth/auth_controller.dart';
import 'package:redroid_mobile/features/me/preference_sections.dart';
import 'package:redroid_mobile/features/me/update/update_controller.dart';
import 'package:redroid_mobile/features/shell/app_shell.dart';
import 'package:redroid_mobile/features/shell/relogin_banner.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

final FutureProvider<String> appVersionLabelProvider = FutureProvider<String>((
  Ref ref,
) async {
  final PackageInfo info = await PackageInfo.fromPlatform();
  return '${info.version} (${info.buildNumber})';
});

/// 02 §5.13.
class MePage extends ConsumerWidget {
  const MePage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final AuthSnapshot? auth = ref.watch(authControllerProvider).asData?.value;
    final Capabilities caps = ref.watch(capabilitiesProvider);
    final ServerProfile? profile = ref
        .watch(activeServerProfileProvider)
        .asData
        ?.value;
    final String? version = ref.watch(appVersionLabelProvider).asData?.value;
    final bool update = ref.watch(updateAvailableProvider);
    return Scaffold(
      backgroundColor: palette.bg,
      body: SafeArea(
        bottom: false,
        child: ListView(
          padding: EdgeInsets.zero,
          children: <Widget>[
            RcPageHeader(title: l10n.meTitle),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                RcSpace.x4,
                RcSpace.x1,
                RcSpace.x4,
                RcSpace.x6,
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: <Widget>[
                  if (caps.promptRelogin)
                    Padding(
                      padding: const EdgeInsets.only(bottom: RcSpace.x3),
                      child: ReloginBanner(
                        onRelogin: () => unawaited(
                          ref.read(authControllerProvider.notifier).logout(),
                        ),
                      ),
                    ),
                  if (caps.compatibleMode)
                    Padding(
                      padding: const EdgeInsets.only(bottom: RcSpace.x3),
                      child: Text(
                        l10n.compatiblePlatform,
                        style: RcType.label.copyWith(
                          color: palette.onWarningContainer,
                        ),
                      ),
                    ),
                  _AccountCard(auth: auth, profile: profile),
                  if (caps.canViewAdmin)
                    Padding(
                      padding: const EdgeInsets.only(top: RcSpace.x4),
                      child: _AdminCard(onTap: () => context.push('/me/admin')),
                    ),
                  PreferenceSections(
                    accountRows: <Widget>[
                      ListTileRow(
                        leading: const Icon(Icons.key_outlined),
                        title: l10n.meChangePassword,
                        onTap: () => context.push('/me/password'),
                      ),
                      ListTileRow(
                        leading: const Icon(Icons.smartphone_outlined),
                        title: l10n.meLoginDevices,
                        onTap: () => context.push('/me/devices'),
                      ),
                    ],
                  ),
                  RcSectionLabel(l10n.meSupport),
                  RcGroupCard(
                    children: <Widget>[
                      ListTileRow(
                        leading: const Icon(Icons.upload_file_outlined),
                        title: l10n.meDiagnostics,
                        onTap: () => context.push('/me/diagnostics'),
                      ),
                      ListTileRow(
                        leading: const Icon(Icons.support_agent_outlined),
                        title: l10n.meContact,
                        onTap: () => context.push('/me/contact'),
                      ),
                      ListTileRow(
                        key: const Key('me-about'),
                        leading: const Icon(Icons.info_outline),
                        title: l10n.meAbout,
                        value: version,
                        badge: update,
                        onTap: () => context.push('/me/about'),
                      ),
                    ],
                  ),
                  const SizedBox(height: RcSpace.x6),
                  RcGroupCard(
                    children: <Widget>[
                      ListTileRow(
                        key: const Key('me-logout'),
                        title: l10n.devicesLogout,
                        danger: true,
                        trailing: const SizedBox.shrink(),
                        onTap: () => unawaited(
                          ref.read(authControllerProvider.notifier).logout(),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _AccountCard extends ConsumerWidget {
  const _AccountCard({required this.auth, required this.profile});

  final AuthSnapshot? auth;
  final ServerProfile? profile;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final String username = auth?.username ?? '';
    final String name = auth?.displayName ?? username;
    final String initial = name.isEmpty
        ? '?'
        : name.characters.first.toUpperCase();
    final ServerProfile? server = profile;
    return RcCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          Row(
            children: <Widget>[
              Container(
                width: 52,
                height: 52,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: palette.primary,
                  shape: BoxShape.circle,
                ),
                child: Text(
                  initial,
                  style: RcType.titleL.copyWith(
                    color: palette.onPrimary,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
              const SizedBox(width: RcSpace.x4),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Text(
                      name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: RcType.titleM.copyWith(
                        color: palette.textPrimary,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    if (username.isNotEmpty && username != name)
                      Text(
                        username,
                        style: RcType.label.copyWith(
                          color: palette.textTertiary,
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: RcSpace.x4),
          Material(
            color: palette.surfaceMuted,
            borderRadius: BorderRadius.circular(RcRadius.md),
            child: InkWell(
              key: const Key('me-server'),
              borderRadius: BorderRadius.circular(RcRadius.md),
              onTap: () => context.push('/me/servers'),
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: RcSpace.x3,
                  vertical: RcSpace.x3 - 2,
                ),
                child: Row(
                  children: <Widget>[
                    const BrandMark(size: 28),
                    const SizedBox(width: RcSpace.x3),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: <Widget>[
                          Text(
                            brandProductName(ref, l10n),
                            style: RcType.label.copyWith(
                              color: palette.textPrimary,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          Text(
                            server?.origin.host ?? auth?.baseUrl ?? '',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: RcType.caption.copyWith(
                              color: palette.textTertiary,
                            ),
                          ),
                        ],
                      ),
                    ),
                    Text(
                      l10n.meSwitchServer,
                      style: RcType.label.copyWith(
                        color: palette.primary,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _AdminCard extends StatelessWidget {
  const _AdminCard({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    return Material(
      color: palette.primaryContainer,
      borderRadius: BorderRadius.circular(RcRadius.lg),
      child: InkWell(
        key: const Key('me-admin'),
        borderRadius: BorderRadius.circular(RcRadius.lg),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: RcSpace.x4,
            vertical: 14,
          ),
          child: Row(
            children: <Widget>[
              Icon(Icons.insights_outlined, color: palette.primary),
              const SizedBox(width: RcSpace.x3),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Text(
                      l10n.meAdmin,
                      style: RcType.body.copyWith(
                        color: palette.onPrimaryContainer,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Text(
                      l10n.meAdminSummary,
                      style: RcType.caption.copyWith(
                        color: palette.onPrimaryContainer,
                      ),
                    ),
                  ],
                ),
              ),
              Icon(Icons.chevron_right, color: palette.primary),
            ],
          ),
        ),
      ),
    );
  }
}
