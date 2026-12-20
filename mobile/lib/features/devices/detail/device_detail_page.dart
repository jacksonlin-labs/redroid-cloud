import 'dart:async';
import 'dart:io';
import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/core/prefs/app_prefs.dart';
import 'package:redroid_mobile/core/server/active_profile.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/buttons.dart';
import 'package:redroid_mobile/core/ui/page_header.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/detail/detail_action.dart';
import 'package:redroid_mobile/features/devices/device_card_model.dart';
import 'package:redroid_mobile/features/devices/device_presentation.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_controller.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_capture.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_store.dart';
import 'package:redroid_mobile/features/session/session_controller.dart';
import 'package:redroid_mobile/features/shell/app_shell.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class DeviceDetailPage extends ConsumerStatefulWidget {
  const DeviceDetailPage({required this.instanceId, super.key});

  final String instanceId;

  @override
  ConsumerState<DeviceDetailPage> createState() => _DeviceDetailPageState();
}

class _DeviceDetailPageState extends ConsumerState<DeviceDetailPage> {
  String? _thumb;
  String? _alias;

  String get _profileId => prefProfileId(ref.read(activeProfileIdProvider));

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    final ThumbnailStore? store = await openThumbnailStore();
    final Map<String, String> aliases = await DeviceMarks(
      ref.read(secureStoreProvider),
    ).readAliases(_profileId);
    if (!mounted) return;
    setState(() {
      _thumb = store?.pathsFor(_profileId)[widget.instanceId];
      _alias = aliases[widget.instanceId];
    });
  }

  Future<void> _rename() async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final TextEditingController controller = TextEditingController(
      text: _alias ?? '',
    );
    final String? alias = await showDialog<String>(
      context: context,
      builder: (BuildContext dialogContext) {
        return AlertDialog(
          title: Text(l10n.renameDevice),
          content: TextField(controller: controller, autofocus: true),
          actions: <Widget>[
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(controller.text),
              child: Text(l10n.saveAlias),
            ),
          ],
        );
      },
    );
    controller.dispose();
    if (alias == null || !mounted) return;
    final DeviceMarks marks = DeviceMarks(ref.read(secureStoreProvider));
    final Map<String, String> next = await marks.readAliases(_profileId);
    if (alias.trim().isEmpty) {
      next.remove(widget.instanceId);
    } else {
      next[widget.instanceId] = alias.trim();
    }
    await marks.writeAliases(_profileId, next);
    if (!mounted) return;
    setState(() => _alias = next[widget.instanceId]);
  }

  /// A session this phone opened before a restart is swapped for a fresh
  /// one before connecting (see DevicesController.releaseInherited).
  Future<void> _connect(DeviceRow? row, String location) async {
    if (row != null) {
      await ref.read(devicesControllerProvider.notifier).releaseInherited(row);
    }
    if (!mounted) return;
    unawaited(context.push(location));
  }

  @override
  Widget build(BuildContext context) {
    final AsyncValue<DevicesState> async = ref.watch(devicesControllerProvider);
    DeviceRow? row;
    for (final DeviceRow candidate
        in async.asData?.value.rows ?? const <DeviceRow>[]) {
      if (candidate.id == widget.instanceId) row = candidate;
    }
    final String id = widget.instanceId;
    return DeviceDetailBody(
      instanceId: id,
      row: row,
      alias: _alias,
      thumbnailPath: _thumb,
      capabilities: ref.watch(capabilitiesProvider),
      onBack: () => context.pop(),
      onRename: () => unawaited(_rename()),
      onConnect: () => unawaited(_connect(row, '/devices/$id/connect')),
      onQuickAction: (QuickAction action) {
        unawaited(_connect(row, '/devices/$id/connect?tool=${action.id}'));
      },
      onRelease: () async {
        final DevicesController devices = ref.read(
          devicesControllerProvider.notifier,
        );
        if (row != null && row.elsewhereSessionId != null) {
          await devices.releaseInherited(row);
          return;
        }
        await ref.read(sessionControllerProvider.notifier).release();
        await devices.retry();
      },
      onReleaseAndConnect: () async {
        final String? sessionId = row?.elsewhereSessionId;
        if (sessionId == null) return;
        await ref
            .read(devicesControllerProvider.notifier)
            .releaseElsewhere(sessionId);
        if (!context.mounted) return;
        unawaited(context.push('/devices/$id/connect'));
      },
    );
  }
}

class DeviceDetailBody extends StatelessWidget {
  const DeviceDetailBody({
    required this.instanceId,
    required this.row,
    required this.capabilities,
    this.alias,
    this.thumbnailPath,
    this.onBack,
    this.onRename,
    this.onConnect,
    this.onQuickAction,
    this.onRelease,
    this.onReleaseAndConnect,
    super.key,
  });

  final String instanceId;
  final DeviceRow? row;
  final Capabilities capabilities;
  final String? alias;
  final String? thumbnailPath;
  final VoidCallback? onBack;
  final VoidCallback? onRename;
  final VoidCallback? onConnect;
  final ValueChanged<QuickAction>? onQuickAction;
  final Future<void> Function()? onRelease;
  final Future<void> Function()? onReleaseAndConnect;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final DeviceRow? device = row;
    final DeviceAvailability availability = device == null
        ? DeviceAvailability.stopped
        : availabilityOf(device);
    final DetailAction action = detailAction(
      availability: availability,
      occupant: device?.occupant,
      l10n: l10n,
    );
    final bool usable =
        availability == DeviceAvailability.idle ||
        availability == DeviceAvailability.mine;
    final List<QuickAction> actions = usable
        ? quickActions(capabilities)
        : const <QuickAction>[];
    final String title = alias?.trim().isNotEmpty == true
        ? alias!.trim()
        : (device?.displayName ?? instanceId);
    final String? release = device?.androidRelease;
    return Scaffold(
      key: const Key('route-device'),
      backgroundColor: palette.bg,
      body: ListView(
        padding: EdgeInsets.zero,
        children: <Widget>[
          _Header(
            path: thumbnailPath,
            dim:
                availability == DeviceAvailability.stopped ||
                availability == DeviceAvailability.offline,
            onBack: onBack,
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(
              RcSpace.x4,
              RcSpace.x4,
              RcSpace.x4,
              RcSpace.x8,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                // Name on its own line(s) with the rename pen, status under
                // it: side by side, a long status broke the name mid-word.
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Expanded(
                      child: Text(
                        title,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: RcType.titleL.copyWith(
                          color: palette.textPrimary,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                    if (onRename != null)
                      RcIconButton(
                        key: const Key('detail-rename'),
                        icon: Icons.edit_outlined,
                        size: 18,
                        color: palette.textTertiary,
                        label: l10n.renameDevice,
                        onPressed: onRename,
                      ),
                  ],
                ),
                const SizedBox(height: RcSpace.x2),
                Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: StatusPill(
                    label: deviceStatusLabel(
                      l10n,
                      availability,
                      device?.occupant,
                    ),
                    tone: deviceStatusTone(availability),
                  ),
                ),
                const SizedBox(height: RcSpace.x3),
                RcPrimaryButton(
                  key: const Key('detail-primary'),
                  label: action.label,
                  icon: action.enabled ? Icons.cast_connected : null,
                  onPressed: action.enabled
                      ? () => _press(context, action.kind)
                      : null,
                ),
                if (actions.isNotEmpty) ...<Widget>[
                  RcSectionLabel(l10n.detailQuick),
                  Row(
                    children: <Widget>[
                      for (int i = 0; i < 4; i++) ...<Widget>[
                        if (i > 0) const SizedBox(width: RcSpace.x3),
                        Expanded(
                          child: i < actions.length
                              ? _QuickTile(
                                  action: actions[i],
                                  onTap: () => onQuickAction?.call(actions[i]),
                                )
                              : const SizedBox.shrink(),
                        ),
                      ],
                    ],
                  ),
                ],
                RcSectionLabel(l10n.detailInfo),
                RcGroupCard(
                  children: <Widget>[
                    ListTileRow(
                      leading: const Icon(Icons.android),
                      title: l10n.detailAndroid,
                      value: release == null || release.isEmpty
                          ? l10n.detailMissing
                          : <String>[
                              release,
                              if (device?.apiLevel != null)
                                '(API ${device!.apiLevel})',
                            ].join(' '),
                    ),
                    if (device != null && device.groupNames.isNotEmpty)
                      ListTileRow(
                        leading: const Icon(Icons.folder_outlined),
                        title: l10n.detailGroups,
                        value: device.groupNames.join('、'),
                      ),
                    ListTileRow(
                      key: const Key('detail-instance'),
                      leading: const Icon(Icons.tag),
                      title: l10n.detailInstance,
                      value: instanceId,
                      trailing: Icon(
                        Icons.copy_rounded,
                        size: 18,
                        color: palette.textTertiary,
                      ),
                      onTap: () {
                        unawaited(
                          Clipboard.setData(ClipboardData(text: instanceId)),
                        );
                        ScaffoldMessenger.of(context).showSnackBar(
                          SnackBar(content: Text(l10n.toolCopied)),
                        );
                      },
                    ),
                  ],
                ),
                if (device != null &&
                    (device.selfHere ||
                        availability == DeviceAvailability.busy)) ...<Widget>[
                  RcSectionLabel(l10n.detailSession),
                  RcGroupCard(
                    children: <Widget>[
                      ListTileRow(
                        leading: const Icon(Icons.person_outline),
                        title: deviceStatusLabel(
                          l10n,
                          availability,
                          device.occupant,
                        ),
                        trailing: device.selfHere && onRelease != null
                            ? RcDangerTextButton(
                                label: l10n.detailRelease,
                                onPressed: () =>
                                    unawaited(_confirmRelease(context)),
                              )
                            : null,
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _confirmRelease(BuildContext context) async {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool? accepted = await showDialog<bool>(
      context: context,
      builder: (BuildContext dialogContext) {
        return AlertDialog(
          content: Text(l10n.moreReleaseBody),
          actions: <Widget>[
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: Text(l10n.moreCancel),
            ),
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: Text(
                l10n.moreReleaseConfirm,
                style: TextStyle(color: RcPalette.of(dialogContext).danger),
              ),
            ),
          ],
        );
      },
    );
    if (accepted != true) return;
    await onRelease?.call();
  }

  void _press(BuildContext context, DetailKind kind) {
    if (kind == DetailKind.releaseAndConnect) {
      final Future<void> Function()? release = onReleaseAndConnect;
      if (release == null) return;
      showDialog<void>(
        context: context,
        builder: (BuildContext dialogContext) {
          final AppLocalizations l10n = AppLocalizations.of(dialogContext);
          return AlertDialog(
            content: Text(l10n.deviceReleaseElsewhere),
            actions: <Widget>[
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(),
                child: Text(l10n.deviceReleaseElsewhereAck),
              ),
              TextButton(
                onPressed: () {
                  Navigator.of(dialogContext).pop();
                  release();
                },
                child: Text(l10n.deviceReleaseAndConnect),
              ),
            ],
          );
        },
      );
      return;
    }
    onConnect?.call();
  }
}

class _QuickTile extends StatelessWidget {
  const _QuickTile({required this.action, required this.onTap});

  final QuickAction action;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final IconData icon = switch (action) {
      QuickAction.install => Icons.inventory_2_outlined,
      QuickAction.upload => Icons.upload_outlined,
      QuickAction.apps => Icons.apps_outlined,
      QuickAction.reboot => Icons.restart_alt,
    };
    return RcCard(
      key: Key('quick-${action.id}'),
      onTap: onTap,
      padding: const EdgeInsets.symmetric(vertical: RcSpace.x3),
      child: Column(
        children: <Widget>[
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: palette.primaryContainer,
              borderRadius: BorderRadius.circular(RcRadius.md),
            ),
            child: Icon(icon, size: 22, color: palette.primary),
          ),
          const SizedBox(height: RcSpace.x2),
          Text(
            quickActionLabel(l10n, action),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: RcType.caption.copyWith(
              color: palette.textPrimary,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }
}

/// 280 pt header: the thumbnail centred as a framed phone over a 40 px blur of
/// itself with a 40 % black scrim; a gradient without one. Back sits on top.
class _Header extends StatelessWidget {
  const _Header({required this.path, required this.dim, this.onBack});

  final String? path;
  final bool dim;
  final VoidCallback? onBack;

  @override
  Widget build(BuildContext context) {
    final RcPalette palette = RcPalette.of(context);
    final double top = MediaQuery.paddingOf(context).top;
    final String? file = path;
    return SizedBox(
      height: 280 + top,
      child: Stack(
        fit: StackFit.expand,
        children: <Widget>[
          if (file == null)
            DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: <Color>[
                    palette.primaryContainer,
                    palette.surfaceMuted,
                  ],
                ),
              ),
            )
          else ...<Widget>[
            ImageFiltered(
              imageFilter: ImageFilter.blur(sigmaX: 40, sigmaY: 40),
              child: Image.file(File(file), fit: BoxFit.cover),
            ),
            const ColoredBox(color: RcPalette.imageScrim),
          ],
          Padding(
            padding: EdgeInsets.fromLTRB(0, top + RcSpace.x4, 0, RcSpace.x5),
            child: Center(
              child: AspectRatio(
                aspectRatio: 9 / 16,
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(RcRadius.lg + 3),
                    border: Border.all(
                      color: RcPalette.streamOnOverlay,
                      width: 3,
                    ),
                  ),
                  child: DeviceThumb(path: file, radius: RcRadius.lg, dim: dim),
                ),
              ),
            ),
          ),
          Positioned(
            left: RcSpace.x2,
            top: top + RcSpace.x2,
            child: RcIconButton(
              key: const Key('detail-back'),
              icon: Icons.chevron_left,
              size: 26,
              color: RcPalette.streamOnOverlay,
              background: RcPalette.streamOverlay,
              label: MaterialLocalizations.of(context).backButtonTooltip,
              onPressed: onBack,
            ),
          ),
        ],
      ),
    );
  }
}
