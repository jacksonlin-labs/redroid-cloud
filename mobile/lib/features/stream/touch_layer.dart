import 'dart:async';

import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart';

import 'package:redroid_mobile/protocol/rc_input/messages.dart';

/// A finger with no pressure sensor reports 0. Send a full press instead.
int touchPressure(double pressure) {
  if (pressure <= 0) return 255;
  final int scaled = (pressure * 255).round();
  if (scaled < 0) return 0;
  if (scaled > 255) return 255;
  return scaled;
}

/// One batch per vsync, and never faster than 60 Hz.
const Duration touchMoveInterval = Duration(microseconds: 16667);

/// Maps raw pointers onto rc-input slots inside the video content rectangle.
class TouchTracker {
  TouchTracker({required this.epoch, required this.content});

  int epoch;
  Rect content;

  final Map<int, int> _slotByPointer = <int, int>{};
  final Map<int, TouchPoint> _held = <int, TouchPoint>{};
  final Map<int, TouchPoint> _pending = <int, TouchPoint>{};
  DateTime? _lastBatchAt;

  bool get hasPending => _pending.isNotEmpty;

  /// Fingers that went down and have not gone up or been cancelled.
  int get pressedPointers => _slotByPointer.length;

  List<RcMessage> down({
    required int pointer,
    required Offset position,
    int pressure = 255,
  }) {
    if (_slotByPointer.containsKey(pointer) || !_covers(position)) {
      return const <RcMessage>[];
    }
    final int? slot = _allocate();
    if (slot == null) return const <RcMessage>[];
    final TouchPoint point = _point(slot, position, pressure);
    _slotByPointer[pointer] = slot;
    _held[slot] = point;
    return <RcMessage>[_touch(RcTouchAction.down, point)];
  }

  void move({
    required int pointer,
    required Offset position,
    int pressure = 255,
  }) {
    final int? slot = _slotByPointer[pointer];
    if (slot == null) return;
    final TouchPoint point = _point(slot, position, pressure);
    _held[slot] = point;
    _pending[slot] = point;
  }

  List<RcMessage> onVsync(DateTime now) {
    if (_pending.isEmpty) return const <RcMessage>[];
    final DateTime? last = _lastBatchAt;
    if (last != null && now.difference(last) < touchMoveInterval) {
      return const <RcMessage>[];
    }
    return _takePending(now);
  }

  List<RcMessage> up({
    required int pointer,
    required Offset position,
    int pressure = 0,
    DateTime? now,
  }) {
    final int? slot = _slotByPointer.remove(pointer);
    if (slot == null) return const <RcMessage>[];
    final DateTime stamped = now ?? DateTime.now();
    final List<RcMessage> messages = _takePending(stamped);
    final TouchPoint point = _point(slot, position, pressure);
    _held.remove(slot);
    messages.add(_touch(RcTouchAction.up, point));
    return messages;
  }

  List<RcMessage> cancelPointer({
    required int pointer,
    Offset? position,
    DateTime? now,
  }) {
    final int? slot = _slotByPointer.remove(pointer);
    if (slot == null) return const <RcMessage>[];
    final DateTime stamped = now ?? DateTime.now();
    final List<RcMessage> messages = _takePending(stamped);
    final TouchPoint? held = _held.remove(slot);
    if (held == null) return messages;
    final TouchPoint point = position == null
        ? held
        : _point(slot, position, held.pressure);
    messages.add(_touch(RcTouchAction.cancel, point));
    return messages;
  }

  List<RcMessage> cancelPressed({DateTime? now}) {
    final DateTime stamped = now ?? DateTime.now();
    final List<RcMessage> messages = _takePending(stamped);
    final List<int> slots = _held.keys.toList()..sort();
    for (final int slot in slots) {
      final TouchPoint? point = _held[slot];
      if (point == null) continue;
      messages.add(_touch(RcTouchAction.cancel, point));
    }
    _held.clear();
    _slotByPointer.clear();
    _pending.clear();
    return messages;
  }

  int? _allocate() {
    for (int slot = 0; slot < 10; slot++) {
      if (!_held.containsKey(slot)) return slot;
    }
    return null;
  }

  bool _covers(Offset position) {
    if (content.width <= 0 || content.height <= 0) return false;
    return position.dx >= content.left &&
        position.dx <= content.right &&
        position.dy >= content.top &&
        position.dy <= content.bottom;
  }

  TouchPoint _point(int slot, Offset position, int pressure) {
    return TouchPoint(
      slot: slot,
      x: _axis(position.dx, content.left, content.width),
      y: _axis(position.dy, content.top, content.height),
      pressure: _pressure(pressure),
    );
  }

  Touch _touch(RcTouchAction action, TouchPoint point) {
    return Touch(
      action: action,
      slot: point.slot,
      x: point.x,
      y: point.y,
      pressure: point.pressure,
      epoch: epoch,
    );
  }

  List<RcMessage> _takePending(DateTime now) {
    if (_pending.isEmpty) return <RcMessage>[];
    final List<int> slots = _pending.keys.toList()..sort();
    final List<TouchPoint> points = <TouchPoint>[];
    for (final int slot in slots) {
      final TouchPoint? point = _pending[slot];
      if (point != null) points.add(point);
    }
    _pending.clear();
    _lastBatchAt = now;
    return <RcMessage>[TouchMoveBatch(epoch: epoch, points: points)];
  }

  int _axis(double value, double origin, double extent) {
    final double local = value - origin;
    final double clamped = local < 0 ? 0 : (local > extent ? extent : local);
    final int scaled = (clamped / extent * 65535).round();
    if (scaled < 0) return 0;
    if (scaled > 65535) return 65535;
    return scaled;
  }

  int _pressure(int pressure) {
    if (pressure < 0) return 0;
    if (pressure > 255) return 255;
    return pressure;
  }
}

class TouchLayer extends StatefulWidget {
  const TouchLayer({
    required this.content,
    required this.epoch,
    required this.onSend,
    required this.onBindCancel,
    super.key,
  });

  final Rect content;
  final int epoch;
  final Future<void> Function(RcMessage message) onSend;
  final void Function(Future<void> Function()? cancel) onBindCancel;

  @override
  State<TouchLayer> createState() => TouchLayerState();
}

class TouchLayerState extends State<TouchLayer> {
  int get pressedPointers => _tracker.pressedPointers;

  late final TouchTracker _tracker;
  bool _scheduled = false;

  @override
  void initState() {
    super.initState();
    _tracker = TouchTracker(epoch: widget.epoch, content: widget.content);
    widget.onBindCancel(_cancelPressed);
  }

  @override
  void didUpdateWidget(TouchLayer oldWidget) {
    super.didUpdateWidget(oldWidget);
    _tracker
      ..epoch = widget.epoch
      ..content = widget.content;
    if (oldWidget.onBindCancel != widget.onBindCancel) {
      oldWidget.onBindCancel(null);
      widget.onBindCancel(_cancelPressed);
    }
  }

  @override
  void dispose() {
    widget.onBindCancel(null);
    super.dispose();
  }

  Future<void> _cancelPressed() async {
    final List<RcMessage> messages = _tracker.cancelPressed();
    for (final RcMessage message in messages) {
      await widget.onSend(message);
    }
  }

  void _emit(List<RcMessage> messages) {
    for (final RcMessage message in messages) {
      unawaited(widget.onSend(message));
    }
  }

  Offset _view(Offset local) => local + widget.content.topLeft;

  void _schedule() {
    if (_scheduled) return;
    _scheduled = true;
    SchedulerBinding.instance.scheduleFrameCallback((Duration _) {
      _scheduled = false;
      if (!mounted) return;
      _emit(_tracker.onVsync(DateTime.now()));
      if (_tracker.hasPending) _schedule();
    });
  }

  @override
  Widget build(BuildContext context) {
    return Listener(
      behavior: HitTestBehavior.opaque,
      onPointerDown: (PointerDownEvent event) {
        _emit(
          _tracker.down(
            pointer: event.pointer,
            position: _view(event.localPosition),
            pressure: touchPressure(event.pressure),
          ),
        );
      },
      onPointerMove: (PointerMoveEvent event) {
        _tracker.move(
          pointer: event.pointer,
          position: _view(event.localPosition),
          pressure: touchPressure(event.pressure),
        );
        if (_tracker.hasPending) _schedule();
      },
      onPointerUp: (PointerUpEvent event) {
        _emit(
          _tracker.up(
            pointer: event.pointer,
            position: _view(event.localPosition),
            pressure: touchPressure(event.pressure),
          ),
        );
      },
      onPointerCancel: (PointerCancelEvent event) {
        _emit(
          _tracker.cancelPointer(
            pointer: event.pointer,
            position: _view(event.localPosition),
          ),
        );
      },
      child: const SizedBox.expand(),
    );
  }
}
