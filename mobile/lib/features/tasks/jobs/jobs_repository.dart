import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/tasks/jobs/job_model.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

class JobsRepository {
  JobsRepository({required this.client});

  final SessionClient client;

  Future<List<JobSummary>> listJobs() async {
    final response = await client.send(
      method: 'GET',
      path: '/api/v1/automation/jobs',
    );
    if (response.statusCode != 200) return const <JobSummary>[];
    return parseJobs(jsonMap(decodeJson(response.body)));
  }

  Future<List<ScriptSummary>> listScripts() async {
    final response = await client.send(
      method: 'GET',
      path: '/api/v1/automation/scripts',
    );
    if (response.statusCode != 200) return const <ScriptSummary>[];
    return parseScripts(jsonMap(decodeJson(response.body)));
  }

  /// The platform requires an Idempotency-Key on job creation (a retry with
  /// the same key returns the same job); without it the run is a 400.
  /// Returns the new job's id so the caller can open its detail.
  Future<String?> runScript(String scriptId, List<String> instanceIds) async {
    final response = await client.send(
      method: 'POST',
      path: '/api/v1/automation/scripts/$scriptId/run',
      jsonBody: <String, Object?>{'instanceIds': instanceIds},
      headers: <String, String>{'Idempotency-Key': newRequestId()},
    );
    if (response.statusCode != 200 && response.statusCode != 201) {
      throw exceptionForResponse(L10n.active, response);
    }
    try {
      final Map<String, Object?> body = jsonMap(decodeJson(response.body));
      final Object? data = body['data'];
      final Object? id = data is Map ? data['id'] : body['id'];
      return id is String ? id : null;
    } on FormatException {
      return null;
    }
  }

  Future<JobDetail> getJob(String jobId) async {
    final response = await client.send(
      method: 'GET',
      path: '/api/v1/automation/jobs/$jobId',
    );
    if (response.statusCode != 200) {
      throw exceptionForResponse(L10n.active, response);
    }
    return JobDetail.fromJson(jsonMap(decodeJson(response.body)));
  }

  Future<void> cancelJob(String jobId) async {
    final response = await client.send(
      method: 'POST',
      path: '/api/v1/automation/jobs/$jobId/cancel',
      jsonBody: <String, Object?>{},
    );
    if (response.statusCode != 200) {
      throw exceptionForResponse(L10n.active, response);
    }
  }
}

final Provider<JobsRepository> jobsRepositoryProvider =
    Provider<JobsRepository>(
      (Ref ref) => JobsRepository(client: ref.watch(sessionClientProvider)),
    );
