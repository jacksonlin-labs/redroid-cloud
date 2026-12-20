import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/widgets.dart';

import 'package:redroid_mobile/features/stream/touch_layer.dart';
import 'package:redroid_mobile/features/stream/video_surface.dart';
import 'package:redroid_mobile/protocol/rc_input/messages.dart';

void main() {
  test('a portrait video in a landscape view ignores black bars and clamps the edge', () {
    final Rect content = contentRect(
      view: const Size(800, 400),
      video: const Size(1080, 2400),
    );
    expect(content, const Rect.fromLTWH(310, 0, 180, 400));

    final TouchTracker tracker = TouchTracker(epoch: 1, content: content);
    expect(tracker.down(pointer: 1, position: const Offset(100, 200)), isEmpty);

    final List<RcMessage> down = tracker.down(
      pointer: 2,
      position: const Offset(310, 0),
    );
    expect(down, <RcMessage>[
      const Touch(
        action: RcTouchAction.down,
        slot: 0,
        x: 0,
        y: 0,
        pressure: 255,
        epoch: 1,
      ),
    ]);

    tracker.move(pointer: 2, position: const Offset(900, 500));
    expect(tracker.onVsync(DateTime.utc(2026, 9, 25)), <RcMessage>[
      const TouchMoveBatch(
        epoch: 1,
        points: <TouchPoint>[
          TouchPoint(slot: 0, x: 65535, y: 65535, pressure: 255),
        ],
      ),
    ]);
  });

  test('five moves in one vsync send one batch of the latest point', () {
    final TouchTracker tracker = TouchTracker(
      epoch: 4,
      content: const Rect.fromLTWH(0, 0, 100, 100),
    );
    tracker.down(pointer: 7, position: const Offset(10, 10));
    for (int i = 1; i <= 5; i++) {
      tracker.move(pointer: 7, position: Offset(10.0 + (i * 10), 10));
    }

    final List<RcMessage> sent = tracker.onVsync(DateTime.utc(2026, 9, 25));

    expect(sent, hasLength(1));
    expect(sent.single, isA<TouchMoveBatch>());
    final TouchMoveBatch batch = sent.single as TouchMoveBatch;
    expect(batch.epoch, 4);
    expect(batch.points, <TouchPoint>[
      const TouchPoint(slot: 0, x: 39321, y: 6554, pressure: 255),
    ]);
  });

  test('an up flushes the pending move before the up', () {
    final DateTime now = DateTime.utc(2026, 9, 25);
    final TouchTracker tracker = TouchTracker(
      epoch: 2,
      content: const Rect.fromLTWH(0, 0, 100, 100),
    );
    tracker.down(pointer: 3, position: const Offset(10, 10));
    tracker.move(pointer: 3, position: const Offset(40, 10));

    expect(
      tracker.up(pointer: 3, position: const Offset(80, 10), now: now),
      <RcMessage>[
        const TouchMoveBatch(
          epoch: 2,
          points: <TouchPoint>[
            TouchPoint(slot: 0, x: 26214, y: 6554, pressure: 255),
          ],
        ),
        const Touch(
          action: RcTouchAction.up,
          slot: 0,
          x: 52428,
          y: 6554,
          pressure: 0,
          epoch: 2,
        ),
      ],
    );
  });

  test('an eleventh finger is dropped and a freed slot is reused', () {
    final TouchTracker tracker = TouchTracker(
      epoch: 1,
      content: const Rect.fromLTWH(0, 0, 100, 100),
    );
    for (int pointer = 0; pointer < 10; pointer++) {
      final List<RcMessage> down = tracker.down(
        pointer: pointer,
        position: const Offset(20, 20),
      );
      expect((down.single as Touch).slot, pointer);
    }
    expect(tracker.down(pointer: 10, position: const Offset(20, 20)), isEmpty);

    tracker.up(pointer: 3, position: const Offset(20, 20));
    final List<RcMessage> reused = tracker.down(
      pointer: 11,
      position: const Offset(20, 20),
    );
    expect((reused.single as Touch).slot, 3);
  });

  test('a second vsync inside 1/60s keeps the move for the next one', () {
    final DateTime start = DateTime.utc(2026, 9, 25);
    final TouchTracker tracker = TouchTracker(
      epoch: 1,
      content: const Rect.fromLTWH(0, 0, 100, 100),
    );
    tracker.down(pointer: 1, position: const Offset(10, 10));
    tracker.move(pointer: 1, position: const Offset(20, 10));
    expect(tracker.onVsync(start), hasLength(1));

    tracker.move(pointer: 1, position: const Offset(30, 10));
    expect(
      tracker.onVsync(start.add(const Duration(milliseconds: 8))),
      isEmpty,
    );
    expect(tracker.hasPending, isTrue);
    expect(
      tracker.onVsync(start.add(const Duration(milliseconds: 17))),
      hasLength(1),
    );
  });

  test('pressed pointers return to zero after up and after cancel', () {
    final TouchTracker tracker = TouchTracker(
      epoch: 1,
      content: const Rect.fromLTWH(0, 0, 100, 100),
    );
    expect(tracker.pressedPointers, 0);
    tracker.down(pointer: 1, position: const Offset(10, 10));
    tracker.down(pointer: 2, position: const Offset(20, 20));
    expect(tracker.pressedPointers, 2);
    tracker.up(pointer: 1, position: const Offset(10, 10));
    expect(tracker.pressedPointers, 1);
    tracker.cancelPressed();
    expect(tracker.pressedPointers, 0);
  });
}
