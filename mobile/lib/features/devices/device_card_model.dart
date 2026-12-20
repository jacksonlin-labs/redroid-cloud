import 'dart:convert';

import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';

enum DeviceAvailability { idle, mine, mineElsewhere, busy, stopped, offline }

class DeviceCardModel {
  const DeviceCardModel({
    required this.instanceId,
    required this.displayName,
    required this.availability,
    required this.pinned,
    this.alias,
    this.androidVersion,
    this.spec,
    this.occupant,
    this.lastUsedAt,
    this.thumbnailPath,
    this.groupIds = const <String>[],
  });

  final String instanceId;
  final String displayName;
  final String? alias;
  final String? androidVersion;
  final String? spec;
  final DeviceAvailability availability;
  final String? occupant;
  final DateTime? lastUsedAt;
  final String? thumbnailPath;
  final bool pinned;
  final List<String> groupIds;

  factory DeviceCardModel.fromRow(
    DeviceRow row, {
    Map<String, String> aliases = const <String, String>{},
    Set<String> pinned = const <String>{},
    List<String> groupIds = const <String>[],
    String? thumbnailPath,
  }) {
    final String? alias = aliases[row.id];
    return DeviceCardModel(
      instanceId: row.id,
      displayName: row.displayName,
      alias: alias == null || alias.trim().isEmpty ? null : alias.trim(),
      androidVersion: row.androidRelease,
      availability: availabilityOf(row),
      occupant: row.occupant,
      thumbnailPath: thumbnailPath,
      pinned: pinned.contains(row.id),
      groupIds: groupIds,
    );
  }
}

class DeviceMarks {
  DeviceMarks(this.store);

  final SecureStore store;

  Future<Set<String>> readPins(String profileId) async {
    return _stringSet(await store.read(pinsStorageKey(profileId)));
  }

  Future<void> writePins(String profileId, Set<String> pins) {
    return store.write(pinsStorageKey(profileId), jsonEncode(pins.toList()));
  }

  Future<Map<String, String>> readAliases(String profileId) async {
    final String? raw = await store.read(aliasStorageKey(profileId));
    if (raw == null || raw.isEmpty) return <String, String>{};
    final Object? decoded = jsonDecode(raw);
    if (decoded is! Map) return <String, String>{};
    return <String, String>{
      for (final MapEntry<Object?, Object?> entry in decoded.entries)
        if (entry.key is String && entry.value is String)
          entry.key! as String: entry.value! as String,
    };
  }

  Future<void> writeAliases(String profileId, Map<String, String> aliases) {
    return store.write(aliasStorageKey(profileId), jsonEncode(aliases));
  }

  Set<String> _stringSet(String? raw) {
    if (raw == null || raw.isEmpty) return <String>{};
    final Object? decoded = jsonDecode(raw);
    if (decoded is! List) return <String>{};
    return <String>{
      for (final Object? item in decoded)
        if (item is String) item,
    };
  }
}

List<DeviceGroup> parseGroups(Map<String, Object?> json) {
  final Object? data = json['data'];
  if (data is! Map) return const <DeviceGroup>[];
  final Object? groups = data['groups'];
  if (groups is! List) return const <DeviceGroup>[];
  return <DeviceGroup>[
    for (final Object? item in groups)
      if (item is Map) DeviceGroup.fromJson(Map<String, Object?>.from(item)),
  ];
}

class DeviceGroup {
  const DeviceGroup({
    required this.id,
    required this.name,
    required this.instanceIds,
  });

  final String id;
  final String name;
  final List<String> instanceIds;

  factory DeviceGroup.fromJson(Map<String, Object?> json) {
    final Object? ids = json['instanceIds'];
    return DeviceGroup(
      id: json['id'] is String ? json['id']! as String : '',
      name: json['name'] is String ? json['name']! as String : '',
      instanceIds: ids is List
          ? <String>[
              for (final Object? id in ids)
                if (id is String) id,
            ]
          : const <String>[],
    );
  }
}

DeviceAvailability availabilityOf(DeviceRow row) {
  if (row.offline) return DeviceAvailability.offline;
  if (row.selfHere) return DeviceAvailability.mine;
  if (row.promptReleaseElsewhere) return DeviceAvailability.mineElsewhere;
  if (row.showLock) return DeviceAvailability.busy;
  if (row.tone == DeviceTone.stopped) return DeviceAvailability.stopped;
  return DeviceAvailability.idle;
}

String pinsStorageKey(String profileId) => 'devices.pins.$profileId';

String aliasStorageKey(String profileId) => 'devices.alias.$profileId';

String deviceTitle(DeviceRow row, Map<String, String> aliases) {
  final String? alias = aliases[row.id];
  if (alias != null && alias.trim().isNotEmpty) return alias.trim();
  return row.displayName;
}

List<DeviceRow> orderPinned(List<DeviceRow> rows, Set<String> pinned) {
  final List<DeviceRow> first = <DeviceRow>[];
  final List<DeviceRow> rest = <DeviceRow>[];
  for (final DeviceRow row in rows) {
    if (pinned.contains(row.id)) {
      first.add(row);
    } else {
      rest.add(row);
    }
  }
  return <DeviceRow>[...first, ...rest];
}

List<DeviceRow> filterDevices({
  required List<DeviceRow> rows,
  required String query,
  required Map<String, String> aliases,
  DeviceAvailability? availability,
  Set<String>? groupInstanceIds,
}) {
  final String needle = query.trim().toLowerCase();
  return <DeviceRow>[
    for (final DeviceRow row in rows)
      if (_matches(
        row,
        needle: needle,
        aliases: aliases,
        availability: availability,
        groupInstanceIds: groupInstanceIds,
      ))
        row,
  ];
}

bool _matches(
  DeviceRow row, {
  required String needle,
  required Map<String, String> aliases,
  required DeviceAvailability? availability,
  required Set<String>? groupInstanceIds,
}) {
  if (availability != null && availabilityOf(row) != availability) return false;
  if (groupInstanceIds != null && !groupInstanceIds.contains(row.id)) {
    return false;
  }
  if (needle.isEmpty) return true;
  final String title = deviceTitle(row, aliases).toLowerCase();
  return title.contains(needle) ||
      row.displayName.toLowerCase().contains(needle);
}

Map<DeviceAvailability, int> availabilityCounts(List<DeviceRow> rows) {
  final Map<DeviceAvailability, int> counts = <DeviceAvailability, int>{
    for (final DeviceAvailability value in DeviceAvailability.values) value: 0,
  };
  for (final DeviceRow row in rows) {
    final DeviceAvailability value = availabilityOf(row);
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}
