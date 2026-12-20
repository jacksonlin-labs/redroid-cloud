import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/devices/device_card_model.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

class DevicesRepository {
  DevicesRepository({required this.client});

  final SessionClient client;

  /// Releases a control session this user holds elsewhere. 200, 204 and 404
  /// all mean the device is free.
  Future<void> releaseControlSession(String sessionId) async {
    final response = await client.send(
      method: 'DELETE',
      path: '/api/v1/control-sessions/$sessionId',
    );
    final int status = response.statusCode;
    if (status == 200 || status == 204 || status == 404) return;
    throw exceptionForResponse(L10n.active, response);
  }

  Future<List<DeviceGroup>> loadGroups() async {
    final response = await client.send(method: 'GET', path: '/api/v1/groups');
    if (response.statusCode != 200) return const <DeviceGroup>[];
    return parseGroups(jsonMap(decodeJson(response.body)));
  }

  Future<List<DeviceRow>> load() async {
    final instancesResponse = await client.send(
      method: 'GET',
      path: '/api/v1/pool/instances',
    );
    if (instancesResponse.statusCode != 200) {
      throw exceptionForResponse(L10n.active, instancesResponse);
    }
    final sessionsResponse = await client.send(
      method: 'GET',
      path: '/api/v1/control-sessions',
    );
    if (sessionsResponse.statusCode != 200) {
      throw exceptionForResponse(L10n.active, sessionsResponse);
    }
    final List<InstanceSnapshot> instances = _instances(instancesResponse.body);
    final List<ControlSessionSnapshot> sessions = _sessions(
      sessionsResponse.body,
    );
    final String selfUserId = client.credentials.userId ?? '';
    await client.keepInheritedControlSessions(<String>{
      for (final ControlSessionSnapshot session in sessions)
        if (session.userId == selfUserId) session.id,
    });
    return <DeviceRow>[
      for (final InstanceSnapshot instance in instances)
        classifyDevice(
          instance: instance,
          sessions: sessions,
          selfUserId: selfUserId,
          localControlSessionId: _localSessionId(instance),
          inheritedSessionIds: client.credentials.inheritedControlSessionIds,
        ),
    ];
  }

  String? _localSessionId(InstanceSnapshot instance) {
    final String? active = instance.activeControlSessionId;
    if (active == null) return null;
    if (client.credentials.trackedControlSessionIds.contains(active)) {
      return active;
    }
    return null;
  }

  List<InstanceSnapshot> _instances(String body) {
    final Map<String, Object?> data = jsonMap(
      jsonMap(decodeJson(body))['data'],
    );
    return <InstanceSnapshot>[
      for (final Object? item in jsonList(data['instances']))
        _instance(jsonMap(item)),
    ];
  }

  List<ControlSessionSnapshot> _sessions(String body) {
    final Map<String, Object?> data = jsonMap(
      jsonMap(decodeJson(body))['data'],
    );
    return <ControlSessionSnapshot>[
      for (final Object? item in jsonList(data['sessions']))
        _session(jsonMap(item)),
    ];
  }

  InstanceSnapshot _instance(Map<String, Object?> json) {
    final Map<String, Object?> controller = jsonMap(json['controller']);
    final Map<String, Object?> stf = jsonMap(json['stf']);
    return InstanceSnapshot(
      id: requiredString(json, 'id'),
      displayName: requiredString(json, 'displayName'),
      androidRelease: optionalString(json, 'androidRelease'),
      desired: requiredString(controller, 'desired'),
      observed: requiredString(controller, 'observed'),
      publication: requiredString(controller, 'publication'),
      stfPresent: optionalBool(stf, 'present'),
      stfReady: optionalBool(stf, 'ready'),
      stfUsing: optionalBool(stf, 'using'),
      ownerLabel: optionalString(stf, 'ownerLabel'),
      activeControlSessionId: optionalString(json, 'activeControlSessionId'),
      apiLevel: json['apiLevel'] is int ? json['apiLevel']! as int : null,
      groupNames: <String>[
        if (json['groups'] case final List<Object?> groups)
          for (final Object? group in groups)
            if (group case {'name': final String name}) name,
      ],
    );
  }

  ControlSessionSnapshot _session(Map<String, Object?> json) {
    return ControlSessionSnapshot(
      id: requiredString(json, 'id'),
      userId: requiredString(json, 'userId'),
      instanceId: requiredString(json, 'instanceId'),
      status: requiredString(json, 'status'),
    );
  }
}
