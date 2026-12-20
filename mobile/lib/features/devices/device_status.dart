enum DeviceTone { idle, occupied, stopped }

class InstanceSnapshot {
  const InstanceSnapshot({
    required this.id,
    required this.displayName,
    required this.androidRelease,
    required this.desired,
    required this.observed,
    required this.publication,
    required this.stfPresent,
    required this.stfReady,
    required this.stfUsing,
    required this.ownerLabel,
    required this.activeControlSessionId,
    this.apiLevel,
    this.groupNames = const <String>[],
  });

  final String id;
  final String displayName;
  final String? androidRelease;
  final String desired;
  final String observed;
  final String publication;
  final bool? stfPresent;
  final bool? stfReady;
  final bool? stfUsing;
  final String? ownerLabel;
  final String? activeControlSessionId;
  final int? apiLevel;
  final List<String> groupNames;
}

class ControlSessionSnapshot {
  const ControlSessionSnapshot({
    required this.id,
    required this.userId,
    required this.instanceId,
    required this.status,
  });

  final String id;
  final String userId;
  final String instanceId;
  final String status;
}

class DeviceRow {
  const DeviceRow({
    required this.id,
    required this.displayName,
    required this.tone,
    required this.showLock,
    required this.showChevron,
    required this.promptReleaseElsewhere,
    required this.androidRelease,
    required this.occupant,
    this.selfHere = false,
    this.elsewhereSessionId,
    this.offline = false,
    this.apiLevel,
    this.groupNames = const <String>[],
  });

  final String id;
  final String displayName;
  final DeviceTone tone;
  final bool showLock;
  final bool showChevron;
  final bool promptReleaseElsewhere;
  final String? androidRelease;
  final String? occupant;

  /// This App holds the device; tapping it resumes the session.
  final bool selfHere;

  /// The same user holds the device from another sign-in (or from before the
  /// App restarted); the platform lets this user release it.
  final String? elsewhereSessionId;

  /// The phone is not present on the device host.
  final bool offline;

  final int? apiLevel;
  final List<String> groupNames;
}

const Set<String> _holdingStatuses = <String>{
  'requested',
  'acquiring',
  'active',
  'reconnecting',
};

DeviceRow classifyDevice({
  required InstanceSnapshot instance,
  required List<ControlSessionSnapshot> sessions,
  required String selfUserId,
  String? localControlSessionId,
  Set<String> inheritedSessionIds = const <String>{},
}) {
  if (!_running(instance)) {
    return DeviceRow(
      id: instance.id,
      displayName: instance.displayName,
      tone: DeviceTone.stopped,
      showLock: false,
      showChevron: false,
      promptReleaseElsewhere: false,
      androidRelease: instance.androidRelease,
      apiLevel: instance.apiLevel,
      groupNames: instance.groupNames,
      occupant: null,
      offline: instance.stfPresent == false,
    );
  }
  for (final ControlSessionSnapshot session in sessions) {
    final bool ownHolding =
        session.instanceId == instance.id &&
        session.userId == selfUserId &&
        _holdingStatuses.contains(session.status);
    if (!ownHolding) continue;
    if (session.id == localControlSessionId) {
      // A session this App already holds stays idle so the row can resume.
      return DeviceRow(
        id: instance.id,
        displayName: instance.displayName,
        tone: DeviceTone.idle,
        showLock: false,
        showChevron: true,
        promptReleaseElsewhere: false,
        androidRelease: instance.androidRelease,
        apiLevel: instance.apiLevel,
        groupNames: instance.groupNames,
        occupant: null,
        selfHere: true,
      );
    }
    if (inheritedSessionIds.contains(session.id)) {
      // Opened by this phone before the App restarted: still "you are using
      // it"; connecting swaps in a fresh session without a prompt.
      return DeviceRow(
        id: instance.id,
        displayName: instance.displayName,
        tone: DeviceTone.idle,
        showLock: false,
        showChevron: true,
        promptReleaseElsewhere: false,
        androidRelease: instance.androidRelease,
        apiLevel: instance.apiLevel,
        groupNames: instance.groupNames,
        occupant: null,
        selfHere: true,
        elsewhereSessionId: session.id,
      );
    }
    return DeviceRow(
      id: instance.id,
      displayName: instance.displayName,
      tone: DeviceTone.occupied,
      showLock: true,
      showChevron: false,
      promptReleaseElsewhere: true,
      androidRelease: instance.androidRelease,
      apiLevel: instance.apiLevel,
      groupNames: instance.groupNames,
      occupant: null,
      elsewhereSessionId: session.id,
    );
  }
  final bool taken =
      instance.activeControlSessionId != null || instance.stfUsing == true;
  if (taken) {
    return DeviceRow(
      id: instance.id,
      displayName: instance.displayName,
      tone: DeviceTone.occupied,
      showLock: true,
      showChevron: false,
      promptReleaseElsewhere: false,
      androidRelease: instance.androidRelease,
      apiLevel: instance.apiLevel,
      groupNames: instance.groupNames,
      occupant: instance.ownerLabel,
    );
  }
  return DeviceRow(
    id: instance.id,
    displayName: instance.displayName,
    tone: DeviceTone.idle,
    showLock: false,
    showChevron: true,
    promptReleaseElsewhere: false,
    androidRelease: instance.androidRelease,
    apiLevel: instance.apiLevel,
    groupNames: instance.groupNames,
    occupant: null,
  );
}

bool _running(InstanceSnapshot instance) {
  if (instance.desired != 'running') return false;
  if (instance.observed != 'available') return false;
  if (instance.publication != 'published') return false;
  if (instance.stfPresent == false) return false;
  if (instance.stfReady == false) return false;
  return true;
}
