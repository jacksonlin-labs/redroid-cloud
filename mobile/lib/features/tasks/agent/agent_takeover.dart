import 'package:redroid_mobile/features/tasks/agent/agent_model.dart';

/// Signals takeover, then waits until the run is paused before a person
/// opens the single control session on that device.
class AgentTakeover {
  AgentTakeover({
    required this.takeover,
    required this.read,
    required this.openSession,
    this.pause = _noPause,
  });

  final Future<AgentRunSummary> Function(String runId) takeover;
  final Future<AgentRunSummary> Function(String runId) read;
  final Future<void> Function(String instanceId) openSession;
  final Future<void> Function() pause;

  static Future<void> _noPause() async {}

  Future<void> acquire(String runId) async {
    AgentRunSummary current = await takeover(runId);
    var spins = 0;
    while (current.status != AgentRunStatus.paused && spins < 8) {
      await pause();
      current = await read(runId);
      spins += 1;
    }
    if (current.status != AgentRunStatus.paused) {
      throw StateError('takeover pending');
    }
    await openSession(current.instanceId);
  }
}
