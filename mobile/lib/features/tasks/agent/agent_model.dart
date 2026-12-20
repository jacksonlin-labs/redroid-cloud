import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/ui/status_pill.dart';

enum AgentRunStatus {
  queued,
  running,
  partial,
  succeeded,
  failed,
  cancelled,
  budgetExhausted,
  paused,
}

AgentRunStatus agentStatusOf(String raw) {
  return switch (raw) {
    'queued' => AgentRunStatus.queued,
    'running' => AgentRunStatus.running,
    'partial' => AgentRunStatus.partial,
    'succeeded' => AgentRunStatus.succeeded,
    'failed' => AgentRunStatus.failed,
    'cancelled' => AgentRunStatus.cancelled,
    'budget_exhausted' => AgentRunStatus.budgetExhausted,
    'paused' => AgentRunStatus.paused,
    _ => AgentRunStatus.failed,
  };
}

bool agentNeedsTakeover(AgentRunStatus status) =>
    status == AgentRunStatus.paused;

bool agentIsActive(AgentRunStatus status) {
  return status == AgentRunStatus.queued ||
      status == AgentRunStatus.running ||
      status == AgentRunStatus.paused;
}

StatusTone agentTone(AgentRunStatus status) {
  return switch (status) {
    AgentRunStatus.queued => StatusTone.warning,
    AgentRunStatus.running => StatusTone.info,
    AgentRunStatus.paused => StatusTone.warning,
    AgentRunStatus.partial => StatusTone.warning,
    AgentRunStatus.succeeded => StatusTone.success,
    AgentRunStatus.failed => StatusTone.danger,
    AgentRunStatus.budgetExhausted => StatusTone.danger,
    AgentRunStatus.cancelled => StatusTone.neutral,
  };
}

class AgentRunSummary {
  const AgentRunSummary({
    required this.id,
    required this.instanceId,
    required this.goal,
    required this.status,
    this.createdAt,
    this.finishedAt,
  });

  final String id;
  final String instanceId;
  final String goal;
  final AgentRunStatus status;
  final DateTime? createdAt;
  final DateTime? finishedAt;

  factory AgentRunSummary.fromJson(Map<String, Object?> json) {
    final String? created = optionalString(json, 'createdAt');
    final String? finished = optionalString(json, 'finishedAt');
    return AgentRunSummary(
      id: requiredString(json, 'id'),
      instanceId: requiredString(json, 'instanceId'),
      goal: requiredString(json, 'goal'),
      status: agentStatusOf(requiredString(json, 'status')),
      createdAt: created == null ? null : DateTime.tryParse(created),
      finishedAt: finished == null ? null : DateTime.tryParse(finished),
    );
  }
}

/// One tool call of a run: what it did and how it went.
class AgentStep {
  const AgentStep({
    required this.sequence,
    required this.toolName,
    required this.status,
    this.summary,
    this.errorMessage,
  });

  final int sequence;
  final String? toolName;
  final String status;
  final String? summary;
  final String? errorMessage;

  static AgentStep fromJson(Map<String, Object?> json) {
    return AgentStep(
      sequence: json['sequence'] is int ? json['sequence'] as int : 0,
      toolName: optionalString(json, 'toolName'),
      status: optionalString(json, 'status') ?? 'queued',
      summary:
          optionalString(json, 'resultSummary') ??
          optionalString(json, 'thinkingSummary'),
      errorMessage: optionalString(json, 'errorMessage'),
    );
  }
}

class AgentRunDetail {
  const AgentRunDetail({
    required this.run,
    required this.steps,
    required this.tokenUsed,
  });

  final AgentRunSummary run;
  final List<AgentStep> steps;
  final int tokenUsed;

  static AgentRunDetail fromJson(Map<String, Object?> json) {
    final Object? steps = json['steps'];
    return AgentRunDetail(
      run: AgentRunSummary.fromJson(json),
      steps: <AgentStep>[
        if (steps is List)
          for (final Object? item in steps)
            if (item is Map) AgentStep.fromJson(jsonMap(item)),
      ],
      tokenUsed: json['tokenUsed'] is int ? json['tokenUsed'] as int : 0,
    );
  }
}

/// A model a run can use (`GET /api/v1/agent/models`).
class AgentModelChoice {
  const AgentModelChoice({
    required this.id,
    required this.name,
    required this.modelId,
  });

  final String id;
  final String name;
  final String modelId;
}

List<AgentModelChoice> parseAgentModels(Map<String, Object?> body) {
  final Object? data = body['data'];
  final Map<String, Object?> envelope = data is Map ? jsonMap(data) : body;
  final Object? models = envelope['models'];
  if (models is! List) return const <AgentModelChoice>[];
  return <AgentModelChoice>[
    for (final Object? item in models)
      if (item is Map &&
          item['id'] is String &&
          item['name'] is String &&
          item['modelId'] is String)
        AgentModelChoice(
          id: item['id'] as String,
          name: item['name'] as String,
          modelId: item['modelId'] as String,
        ),
  ];
}

List<AgentRunSummary> parseAgentRuns(Map<String, Object?> body) {
  final Object? data = body['data'];
  final Map<String, Object?> envelope = data is Map ? jsonMap(data) : body;
  final Object? runs = envelope['runs'];
  if (runs is! List) return const <AgentRunSummary>[];
  return <AgentRunSummary>[
    for (final Object? item in runs)
      if (item is Map) AgentRunSummary.fromJson(jsonMap(item)),
  ];
}
