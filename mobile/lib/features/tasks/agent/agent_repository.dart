import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_model.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

class AgentRepository {
  AgentRepository({required this.client});

  final SessionClient client;

  Future<List<AgentRunSummary>> listRuns() async {
    final response = await client.send(
      method: 'GET',
      path: '/api/v1/agent/runs',
    );
    if (response.statusCode != 200) return const <AgentRunSummary>[];
    return parseAgentRuns(jsonMap(decodeJson(response.body)));
  }

  /// Models this user may start a run with. A platform without the route
  /// (404) has no way to pick one, so the App cannot start runs there.
  Future<List<AgentModelChoice>> listModels() async {
    final response = await client.send(
      method: 'GET',
      path: '/api/v1/agent/models',
    );
    if (response.statusCode != 200) return const <AgentModelChoice>[];
    return parseAgentModels(jsonMap(decodeJson(response.body)));
  }

  Future<AgentRunSummary> start({
    required String instanceId,
    required String modelConfigId,
    required String goal,
  }) async {
    final response = await client.send(
      method: 'POST',
      path: '/api/v1/agent/runs',
      jsonBody: <String, Object?>{
        'instanceId': instanceId,
        'modelConfigId': modelConfigId,
        'goal': goal,
      },
    );
    if (response.statusCode != 201 && response.statusCode != 200) {
      throw exceptionForResponse(L10n.active, response);
    }
    return _summary(response.body);
  }

  Future<void> cancel(String runId) async {
    final response = await client.send(
      method: 'POST',
      path: '/api/v1/agent/runs/$runId/cancel',
      jsonBody: const <String, Object?>{},
    );
    if (response.statusCode != 200) {
      throw exceptionForResponse(L10n.active, response);
    }
  }

  Future<AgentRunSummary> takeover(String runId) async {
    final response = await client.send(
      method: 'POST',
      path: '/api/v1/agent/runs/$runId/takeover',
      jsonBody: const <String, Object?>{},
    );
    if (response.statusCode != 200) {
      throw FormatException('takeover ${response.statusCode}');
    }
    return _summary(response.body);
  }

  Future<AgentRunSummary> read(String runId) async {
    return (await detail(runId)).run;
  }

  Future<AgentRunDetail> detail(String runId) async {
    final response = await client.send(
      method: 'GET',
      path: '/api/v1/agent/runs/$runId',
    );
    if (response.statusCode != 200) {
      throw exceptionForResponse(L10n.active, response);
    }
    final Map<String, Object?> json = jsonMap(decodeJson(response.body));
    final Object? data = json['data'];
    return AgentRunDetail.fromJson(data is Map ? jsonMap(data) : json);
  }

  AgentRunSummary _summary(String body) {
    final Map<String, Object?> json = jsonMap(decodeJson(body));
    final Object? data = json['data'];
    return AgentRunSummary.fromJson(data is Map ? jsonMap(data) : json);
  }
}

final Provider<AgentRepository> agentRepositoryProvider =
    Provider<AgentRepository>(
      (Ref ref) => AgentRepository(client: ref.watch(sessionClientProvider)),
    );
