import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/theme/brand_mark.dart';
import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/core/ui/page_header.dart';
import 'package:redroid_mobile/core/ui/rc_card.dart';
import 'package:redroid_mobile/core/ui/rows.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';
import 'package:redroid_mobile/features/admin/admin_quota.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/features/devices/devices_controller.dart';
import 'package:redroid_mobile/features/shell/app_shell.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';
import 'package:redroid_mobile/features/admin/license_labels.dart';

/// Control-session statuses that still hold a device (platform phase 3).
const Set<String> _live = <String>{
  'requested',
  'acquiring',
  'active',
  'reconnecting',
};

class AdminSession {
  const AdminSession({
    required this.id,
    required this.instanceId,
    this.userId = '',
    this.status = 'active',
    this.startedAt,
  });

  final String id;
  final String instanceId;
  final String userId;
  final String status;
  final DateTime? startedAt;
}

class AdminSnapshot {
  const AdminSnapshot({
    required this.instancesUsed,
    required this.instancesMax,
    required this.mobileUsed,
    required this.mobileMax,
    required this.capacity,
    required this.sessions,
    this.state = 'unlicensed',
    this.edition,
    this.expiresAt,
  });

  final int instancesUsed;
  final int instancesMax;
  final int mobileUsed;
  final int mobileMax;
  final List<(String, int, int)> capacity;
  final List<AdminSession> sessions;
  final String state;
  final String? edition;
  final DateTime? expiresAt;

  static const AdminSnapshot empty = AdminSnapshot(
    instancesUsed: 0,
    instancesMax: 0,
    mobileUsed: 0,
    mobileMax: 0,
    capacity: <(String, int, int)>[],
    sessions: <AdminSession>[],
  );
}

Future<bool> confirmForceRelease(BuildContext context) async {
  final bool? ok = await showDialog<bool>(
    context: context,
    builder: (BuildContext dialogContext) {
      final AppLocalizations l10n = AppLocalizations.of(dialogContext);
      return AlertDialog(
        content: Text(l10n.adminForceBody),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.moreCancel),
          ),
          TextButton(
            key: const Key('force-release-confirm'),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(
              l10n.adminForceRelease,
              style: TextStyle(color: RcPalette.of(dialogContext).danger),
            ),
          ),
        ],
      );
    },
  );
  return ok == true;
}

/// 02 §5.14.
class AdminPage extends ConsumerStatefulWidget {
  const AdminPage({super.key});

  @override
  ConsumerState<AdminPage> createState() => _AdminPageState();
}

class _AdminPageState extends ConsumerState<AdminPage> {
  AdminSnapshot _snapshot = AdminSnapshot.empty;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    final SessionClient client = ref.read(sessionClientProvider);
    try {
      final AdminSnapshot next = await loadAdmin(client);
      if (!mounted) return;
      setState(() => _snapshot = next);
    } on SessionLostException {
      return;
    }
  }

  Future<void> _release(String id) async {
    final bool ok = await confirmForceRelease(context);
    if (!ok || !mounted) return;
    final ScaffoldMessengerState messenger = ScaffoldMessenger.of(context);
    final String released = AppLocalizations.of(context).adminReleased;
    final response = await ref
        .read(sessionClientProvider)
        .send(
          method: 'POST',
          path: '/api/v1/control-sessions/$id/actions/force-release',
          jsonBody: <String, Object?>{'confirm': id, 'reason': 'mobile admin'},
        );
    if (response.statusCode != 200 && response.statusCode != 204) {
      messenger.showSnackBar(
        SnackBar(
          content: Text(exceptionForResponse(L10n.active, response).message),
        ),
      );
      return;
    }
    messenger.showSnackBar(SnackBar(content: Text(released)));
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final Capabilities caps = ref.watch(capabilitiesProvider);
    final String self =
        ref.read(sessionClientProvider).credentials.userId ?? '';
    final Map<String, String> names = <String, String>{
      for (final DeviceRow row
          in ref.watch(devicesControllerProvider).asData?.value.rows ??
              const <DeviceRow>[])
        row.id: row.displayName,
    };
    final AdminSnapshot data = _snapshot;
    final List<AdminSession> live = <AdminSession>[
      for (final AdminSession session in data.sessions)
        if (_live.contains(session.status)) session,
    ];
    return Scaffold(
      key: const Key('route-admin'),
      backgroundColor: palette.bg,
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: _load,
          child: ListView(
            padding: EdgeInsets.zero,
            children: <Widget>[
              RcPageHeader(title: l10n.meAdmin, onBack: () => context.pop()),
              Padding(
                padding: const EdgeInsets.fromLTRB(
                  RcSpace.x4,
                  0,
                  RcSpace.x4,
                  RcSpace.x8,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: <Widget>[
                    RcSectionLabel(l10n.adminLicense, top: RcSpace.x2),
                    RcCard(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: <Widget>[
                          Row(
                            children: <Widget>[
                              Expanded(
                                child: Text(
                                  data.edition == null
                                      ? brandProductName(ref, l10n)
                                      : _edition(l10n, data),
                                  style: RcType.titleM.copyWith(
                                    color: palette.textPrimary,
                                  ),
                                ),
                              ),
                              StatusPill(
                                label: licenseStateLabel(l10n, data.state),
                                tone: licenseStateTone(data.state),
                              ),
                            ],
                          ),
                          const SizedBox(height: RcSpace.x1),
                          Text(
                            data.expiresAt == null
                                ? l10n.adminNoExpiry
                                : l10n.adminExpires(_date(data.expiresAt!)),
                            style: RcType.label.copyWith(
                              color: palette.textSecondary,
                            ),
                          ),
                          const SizedBox(height: RcSpace.x3),
                          QuotaBar(
                            label: l10n.adminInstances,
                            value: l10n.adminCount(
                              data.instancesUsed,
                              data.instancesMax,
                            ),
                            used: data.instancesUsed,
                            total: data.instancesMax,
                          ),
                          QuotaBar(
                            label: l10n.adminMobile,
                            value: l10n.adminCount(
                              data.mobileUsed,
                              data.mobileMax,
                            ),
                            used: data.mobileUsed,
                            total: data.mobileMax,
                          ),
                        ],
                      ),
                    ),
                    if (data.capacity.isNotEmpty) ...<Widget>[
                      RcSectionLabel(l10n.adminCapacity),
                      RcCard(
                        child: Column(
                          children: <Widget>[
                            for (final (String key, int used, int total)
                                in data.capacity)
                              if (_capacityLabel(l10n, key) != null)
                                QuotaBar(
                                  label: _capacityLabel(l10n, key)!,
                                  value: _capacityValue(l10n, key, used, total),
                                  used: used,
                                  total: total,
                                ),
                          ],
                        ),
                      ),
                    ],
                    RcSectionLabel(l10n.adminSessions),
                    if (live.isEmpty)
                      RcCard(
                        child: Text(
                          l10n.adminNoSessions,
                          style: RcType.body.copyWith(
                            color: palette.textSecondary,
                          ),
                        ),
                      )
                    else
                      RcGroupCard(
                        children: <Widget>[
                          for (final AdminSession session in live)
                            ListTileRow(
                              key: Key('session-${session.id}'),
                              leading: const Icon(Icons.smartphone_outlined),
                              title:
                                  names[session.instanceId] ??
                                  session.instanceId,
                              value: _who(l10n, session, self),
                              trailing: caps.canForceRelease
                                  ? IconButton(
                                      key: Key('release-${session.id}'),
                                      tooltip: l10n.adminForceRelease,
                                      onPressed: () =>
                                          unawaited(_release(session.id)),
                                      icon: Icon(
                                        Icons.logout,
                                        color: palette.danger,
                                      ),
                                    )
                                  : null,
                            ),
                        ],
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  String _who(AppLocalizations l10n, AdminSession session, String self) {
    final DateTime? started = session.startedAt;
    final Duration held = started == null
        ? Duration.zero
        : DateTime.now().difference(started.toLocal());
    final String duration = held.inHours > 0
        ? l10n.adminHours(held.inHours, held.inMinutes % 60)
        : l10n.adminMinutes(held.inMinutes);
    return session.userId == self
        ? l10n.adminSessionYou(duration)
        : l10n.adminSessionOther(duration);
  }
}

String _edition(AppLocalizations l10n, AdminSnapshot data) =>
    licenseEditionLabel(l10n, data.edition);

String _date(DateTime value) {
  final DateTime local = value.toLocal();
  return '${local.year}-${local.month.toString().padLeft(2, '0')}-'
      '${local.day.toString().padLeft(2, '0')}';
}

/// 02 §5.14 shows CPU, memory and disk; inodes and pids stay off the phone.
String? _capacityLabel(AppLocalizations l10n, String key) {
  return switch (key) {
    'cpuMillicores' => l10n.adminCpu,
    'memoryBytes' => l10n.adminMemory,
    'diskBytes' => l10n.adminDisk,
    _ => null,
  };
}

String _capacityValue(AppLocalizations l10n, String key, int used, int total) {
  String one(double value) =>
      value >= 100 ? value.round().toString() : value.toStringAsFixed(1);
  if (key == 'cpuMillicores') {
    return l10n.adminCores(one(used / 1000), one(total / 1000));
  }
  const double gb = 1024 * 1024 * 1024;
  return l10n.adminGb(one(used / gb), one(total / gb));
}

Future<AdminSnapshot> loadAdmin(SessionClient client) async {
  final license = await client.send(method: 'GET', path: '/api/v1/license');
  final dashboard = await client.send(
    method: 'GET',
    path: '/api/v1/controller/dashboard',
  );
  final sessions = await client.send(
    method: 'GET',
    path: '/api/v1/control-sessions',
  );
  final Map<String, Object?> status = _envelope(license.body);
  final Object? payload = status['license'];
  final Map<String, Object?> licensed = payload is Map
      ? jsonMap(payload)
      : <String, Object?>{};
  final Object? expires = licensed['expiresAt'];
  return AdminSnapshot(
    instancesUsed: _usage(license.body, 'instances'),
    instancesMax: _limit(license.body, 'maxInstances'),
    mobileUsed: _usage(license.body, 'mobileDevices'),
    mobileMax: _limit(license.body, 'maxMobileDevices'),
    capacity: _capacity(dashboard.body),
    sessions: _sessions(sessions.body),
    state: status['state'] is String
        ? status['state']! as String
        : 'unlicensed',
    edition: licensed['edition'] is String
        ? licensed['edition']! as String
        : null,
    expiresAt: expires is String ? DateTime.tryParse(expires) : null,
  );
}

Map<String, Object?> _envelope(String body) {
  if (body.isEmpty) return <String, Object?>{};
  final Object? decoded = decodeJson(body);
  if (decoded is! Map) return <String, Object?>{};
  final Map<String, Object?> json = jsonMap(decoded);
  final Object? data = json['data'];
  return data is Map ? jsonMap(data) : json;
}

int _usage(String body, String key) {
  final Object? usage = _envelope(body)['usage'];
  if (usage is! Map) return 0;
  final Object? value = jsonMap(usage)[key];
  return value is int ? value : 0;
}

int _limit(String body, String key) {
  final Object? limits = _envelope(body)['effectiveLimits'];
  if (limits is! Map) return 0;
  final Object? value = jsonMap(limits)[key];
  return value is int ? value : 0;
}

List<(String, int, int)> _capacity(String body) {
  final Object? capacity = _envelope(body)['capacity'];
  if (capacity is! Map) return const <(String, int, int)>[];
  final List<(String, int, int)> rows = <(String, int, int)>[];
  for (final MapEntry<String, Object?> entry in jsonMap(capacity).entries) {
    if (entry.value is! Map) continue;
    final Map<String, Object?> value = jsonMap(entry.value);
    final Object? used = value['used'];
    final Object? total = value['total'];
    if (used is int && total is int) rows.add((entry.key, used, total));
  }
  return rows;
}

List<AdminSession> _sessions(String body) {
  final Object? sessions = _envelope(body)['sessions'];
  if (sessions is! List) return const <AdminSession>[];
  return <AdminSession>[
    for (final Object? item in sessions)
      if (item is Map)
        AdminSession(
          id: requiredString(jsonMap(item), 'id'),
          instanceId: requiredString(jsonMap(item), 'instanceId'),
          userId: jsonMap(item)['userId'] is String
              ? jsonMap(item)['userId']! as String
              : '',
          status: jsonMap(item)['status'] is String
              ? jsonMap(item)['status']! as String
              : 'active',
          startedAt: jsonMap(item)['startedAt'] is String
              ? DateTime.tryParse(jsonMap(item)['startedAt']! as String)
              : null,
        ),
  ];
}
