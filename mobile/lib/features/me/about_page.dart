import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'package:redroid_mobile/core/theme/brand_mark.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/dialogs.dart';
import 'package:redroid_mobile/core/ui/page_header.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/features/admin/license_labels.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';
import 'package:redroid_mobile/features/me/update/update_controller.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// 02 §5.13 About: logo, product name, App version, platform version,
/// license (edition · state), check for updates, legal, open source.
class AboutPage extends ConsumerStatefulWidget {
  const AboutPage({super.key});

  @override
  ConsumerState<AboutPage> createState() => _AboutPageState();
}

class _AboutPageState extends ConsumerState<AboutPage> {
  String _version = '—';

  @override
  void initState() {
    super.initState();
    Future<void>(() async {
      try {
        final PackageInfo info = await PackageInfo.fromPlatform();
        if (!mounted) return;
        setState(() {
          _version = '${info.version} (${info.buildNumber})';
        });
      } on Object {
        if (!mounted) return;
        setState(() => _version = '—');
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final MobileConfig? config = ref.watch(mobileConfigProvider).asData?.value;
    final bool update = ref.watch(updateAvailableProvider);
    final String platform = config == null || config.platformVersion.isEmpty
        ? '—'
        : config.platformVersion;
    return Scaffold(
      key: const Key('route-about'),
      backgroundColor: palette.bg,
      body: SafeArea(
        bottom: false,
        child: ListView(
          padding: const EdgeInsets.only(bottom: RcSpace.x8),
          children: <Widget>[
            RcPageHeader(
              title: l10n.meAbout,
              onBack: () =>
                  context.canPop() ? context.pop() : context.go('/me'),
            ),
            const SizedBox(height: RcSpace.x4),
            const Center(child: BrandMark(size: 72)),
            const SizedBox(height: RcSpace.x3),
            Text(
              brandProductName(ref, l10n),
              key: const Key('about-product'),
              textAlign: TextAlign.center,
              style: RcType.titleL.copyWith(color: palette.textPrimary),
            ),
            const SizedBox(height: RcSpace.x1),
            Text(
              _version,
              textAlign: TextAlign.center,
              style: RcType.caption.copyWith(color: palette.textTertiary),
            ),
            const SizedBox(height: RcSpace.x6),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: RcSpace.x4),
              child: RcGroupCard(
                children: <Widget>[
                  ListTileRow(
                    key: const Key('about-platform'),
                    title: l10n.mePlatformVersion,
                    value: platform,
                  ),
                  ListTileRow(
                    key: const Key('about-license'),
                    title: l10n.meLicense,
                    value: licenseSummary(
                      l10n,
                      config?.licenseState,
                      config?.licenseEdition,
                    ),
                  ),
                  ListTileRow(
                    key: const Key('about-check-update'),
                    title: l10n.meCheckUpdate,
                    badge: update,
                    value: update
                        ? l10n.updateNewVersion(config?.release?.version ?? '')
                        : null,
                    onTap: () {
                      if (update) {
                        context.push('/force-update?optional=1');
                        return;
                      }
                      showRcToast(context, l10n.meUpToDate, success: true);
                    },
                  ),
                ],
              ),
            ),
            const SizedBox(height: RcSpace.x4),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: RcSpace.x4),
              child: RcGroupCard(
                children: <Widget>[
                  ListTileRow(
                    title: l10n.termsTitle,
                    onTap: () => context.push('/legal/terms'),
                  ),
                  ListTileRow(
                    title: l10n.privacyTitle,
                    onTap: () => context.push('/legal/privacy'),
                  ),
                  ListTileRow(
                    title: l10n.meOpenSource,
                    onTap: () => showLicensePage(context: context),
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
