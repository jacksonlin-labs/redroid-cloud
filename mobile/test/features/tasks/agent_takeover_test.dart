import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/tasks/agent/agent_model.dart';
import 'package:redroid_mobile/features/tasks/agent/agent_takeover.dart';

AgentRunSummary _run(AgentRunStatus status) {
  return AgentRunSummary(
    id: 'run-1',
    instanceId: 'dev-1',
    goal: 'open settings',
    status: status,
  );
}

void main() {
  test('a control session opens only after takeover pauses the run', () async {
    final List<String> opened = <String>[];
    var reads = 0;
    final AgentTakeover flow = AgentTakeover(
      takeover: (String id) async => _run(AgentRunStatus.running),
      read: (String id) async {
        reads += 1;
        return _run(reads < 2 ? AgentRunStatus.running : AgentRunStatus.paused);
      },
      openSession: (String instanceId) async {
        opened.add(instanceId);
      },
    );
    await flow.acquire('run-1');
    expect(opened, <String>['dev-1']);
    expect(reads, 2);
  });

  test('a still-running takeover does not open a control session', () async {
    var opened = false;
    final AgentTakeover flow = AgentTakeover(
      takeover: (String id) async => _run(AgentRunStatus.running),
      read: (String id) async => _run(AgentRunStatus.running),
      openSession: (String instanceId) async {
        opened = true;
      },
    );
    await expectLater(flow.acquire('run-1'), throwsStateError);
    expect(opened, isFalse);
  });
}
