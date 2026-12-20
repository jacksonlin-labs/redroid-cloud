import 'package:flutter_test/flutter_test.dart';
import 'package:redroid_mobile/features/devices/device_status.dart';

void main() {
  test('an idle running phone shows the release and a chevron', () {
    final DeviceRow row = classifyDevice(
      instance: _instance(androidRelease: '14'),
      sessions: const <ControlSessionSnapshot>[],
      selfUserId: 'me',
    );

    expect(row.tone, DeviceTone.idle);
    expect(row.showChevron, isTrue);
    expect(row.showLock, isFalse);
    expect(row.promptReleaseElsewhere, isFalse);
    expect(row.androidRelease, '14');
  });

  test('a phone held by someone else shows the occupant and a lock', () {
    final DeviceRow row = classifyDevice(
      instance: _instance(
        ownerLabel: 'alice',
        using: true,
        activeControlSessionId: '11111111-1111-4111-8111-111111111111',
      ),
      sessions: const <ControlSessionSnapshot>[],
      selfUserId: 'me',
    );

    expect(row.tone, DeviceTone.occupied);
    expect(row.showLock, isTrue);
    expect(row.showChevron, isFalse);
    expect(row.occupant, 'alice');
    expect(row.promptReleaseElsewhere, isFalse);
  });

  test(
    'a phone this user holds on another terminal asks them to release it there',
    () {
      final DeviceRow row = classifyDevice(
        instance: _instance(
          ownerLabel: 'alice',
          using: true,
          activeControlSessionId: '11111111-1111-4111-8111-111111111111',
        ),
        sessions: const <ControlSessionSnapshot>[
          ControlSessionSnapshot(
            id: '11111111-1111-4111-8111-111111111111',
            userId: 'me',
            instanceId: 'ins-1',
            status: 'active',
          ),
        ],
        selfUserId: 'me',
      );

      expect(row.promptReleaseElsewhere, isTrue);
      expect(row.showLock, isTrue);
      expect(row.tone, DeviceTone.occupied);
    },
  );

  test(
    'a control session this app is holding is not treated as another terminal',
    () {
      final DeviceRow row = classifyDevice(
        instance: _instance(
          activeControlSessionId: '11111111-1111-4111-8111-111111111111',
          using: true,
          ownerLabel: 'alice',
        ),
        sessions: const <ControlSessionSnapshot>[
          ControlSessionSnapshot(
            id: '11111111-1111-4111-8111-111111111111',
            userId: 'me',
            instanceId: 'ins-1',
            status: 'active',
          ),
        ],
        selfUserId: 'me',
        localControlSessionId: '11111111-1111-4111-8111-111111111111',
      );

      expect(row.promptReleaseElsewhere, isFalse);
      // It must stay tappable, not fall through to "被 alice 使用中" with a lock.
      expect(row.selfHere, isTrue);
      expect(row.showChevron, isTrue);
      expect(row.showLock, isFalse);
    },
  );

  test(
    'a phone that is not running is gray even if a session id is still set',
    () {
      final DeviceRow row = classifyDevice(
        instance: _instance(
          desired: 'stopped',
          observed: 'absent',
          activeControlSessionId: '11111111-1111-4111-8111-111111111111',
        ),
        sessions: const <ControlSessionSnapshot>[],
        selfUserId: 'me',
      );

      expect(row.tone, DeviceTone.stopped);
      expect(row.showLock, isFalse);
      expect(row.showChevron, isFalse);
    },
  );

  test('an explicit offline STF flag counts as not running', () {
    expect(
      classifyDevice(
        instance: _instance(ready: false),
        sessions: const <ControlSessionSnapshot>[],
        selfUserId: 'me',
      ).tone,
      DeviceTone.stopped,
    );
    expect(
      classifyDevice(
        instance: _instance(present: false),
        sessions: const <ControlSessionSnapshot>[],
        selfUserId: 'me',
      ).tone,
      DeviceTone.stopped,
    );
  });
}

InstanceSnapshot _instance({
  String? androidRelease = '14',
  String desired = 'running',
  String observed = 'available',
  String publication = 'published',
  bool? present = true,
  bool? ready = true,
  bool? using = false,
  String? ownerLabel,
  String? activeControlSessionId,
}) {
  return InstanceSnapshot(
    id: 'ins-1',
    displayName: 'Pixel',
    androidRelease: androidRelease,
    desired: desired,
    observed: observed,
    publication: publication,
    stfPresent: present,
    stfReady: ready,
    stfUsing: using,
    ownerLabel: ownerLabel,
    activeControlSessionId: activeControlSessionId,
  );
}
