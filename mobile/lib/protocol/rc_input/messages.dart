sealed class RcMessage {
  const RcMessage();

  int get type;
}

enum RcTouchAction { down, up, move, cancel }

enum RcKeyAction { down, up, press }

enum RcDeviceActionKind {
  backOrScreenOn,
  expandNotifications,
  expandSettings,
  collapsePanels,
  rotate,
  resetVideo,
  startApp,
}

final class TouchPoint {
  const TouchPoint({
    required this.slot,
    required this.x,
    required this.y,
    required this.pressure,
  });

  final int slot;
  final int x;
  final int y;
  final int pressure;

  @override
  bool operator ==(Object other) {
    return other is TouchPoint &&
        other.slot == slot &&
        other.x == x &&
        other.y == y &&
        other.pressure == pressure;
  }

  @override
  int get hashCode => Object.hash(slot, x, y, pressure);
}

final class Touch extends RcMessage {
  const Touch({
    required this.action,
    required this.slot,
    required this.x,
    required this.y,
    required this.pressure,
    required this.epoch,
  });

  final RcTouchAction action;
  final int slot;
  final int x;
  final int y;
  final int pressure;
  final int epoch;

  @override
  int get type => 0x01;

  @override
  bool operator ==(Object other) {
    return other is Touch &&
        other.action == action &&
        other.slot == slot &&
        other.x == x &&
        other.y == y &&
        other.pressure == pressure &&
        other.epoch == epoch;
  }

  @override
  int get hashCode => Object.hash(action, slot, x, y, pressure, epoch);
}

final class TouchMoveBatch extends RcMessage {
  const TouchMoveBatch({required this.epoch, required this.points});

  final int epoch;
  final List<TouchPoint> points;

  @override
  int get type => 0x02;

  @override
  bool operator ==(Object other) {
    if (other is! TouchMoveBatch ||
        other.epoch != epoch ||
        other.points.length != points.length) {
      return false;
    }
    for (int i = 0; i < points.length; i++) {
      if (other.points[i] != points[i]) {
        return false;
      }
    }
    return true;
  }

  @override
  int get hashCode => Object.hash(epoch, Object.hashAll(points));
}

final class Key extends RcMessage {
  const Key({
    required this.seq,
    required this.action,
    required this.keycode,
    required this.metaState,
  });

  final int seq;
  final RcKeyAction action;
  final int keycode;
  final int metaState;

  @override
  int get type => 0x03;

  @override
  bool operator ==(Object other) {
    return other is Key &&
        other.seq == seq &&
        other.action == action &&
        other.keycode == keycode &&
        other.metaState == metaState;
  }

  @override
  int get hashCode => Object.hash(seq, action, keycode, metaState);
}

final class TextInput extends RcMessage {
  const TextInput({required this.seq, required this.text});

  final int seq;
  final String text;

  @override
  int get type => 0x04;

  @override
  bool operator ==(Object other) {
    return other is TextInput && other.seq == seq && other.text == text;
  }

  @override
  int get hashCode => Object.hash(seq, text);
}

final class Scroll extends RcMessage {
  const Scroll({
    required this.x,
    required this.y,
    required this.h,
    required this.v,
    required this.epoch,
  });

  final int x;
  final int y;
  final int h;
  final int v;
  final int epoch;

  @override
  int get type => 0x05;

  @override
  bool operator ==(Object other) {
    return other is Scroll &&
        other.x == x &&
        other.y == y &&
        other.h == h &&
        other.v == v &&
        other.epoch == epoch;
  }

  @override
  int get hashCode => Object.hash(x, y, h, v, epoch);
}

final class ClipboardSet extends RcMessage {
  const ClipboardSet({
    required this.seq,
    required this.paste,
    required this.text,
  });

  final int seq;
  final bool paste;
  final String text;

  @override
  int get type => 0x06;

  @override
  bool operator ==(Object other) {
    return other is ClipboardSet &&
        other.seq == seq &&
        other.paste == paste &&
        other.text == text;
  }

  @override
  int get hashCode => Object.hash(seq, paste, text);
}

final class DeviceAction extends RcMessage {
  const DeviceAction({
    required this.seq,
    required this.action,
    this.packageName,
  });

  final int seq;
  final RcDeviceActionKind action;
  final String? packageName;

  @override
  int get type => 0x07;

  @override
  bool operator ==(Object other) {
    return other is DeviceAction &&
        other.seq == seq &&
        other.action == action &&
        other.packageName == packageName;
  }

  @override
  int get hashCode => Object.hash(seq, action, packageName);
}

final class Ping extends RcMessage {
  const Ping({required this.seq, required this.clientTs});

  final int seq;
  final int clientTs;

  @override
  int get type => 0x08;

  @override
  bool operator ==(Object other) {
    return other is Ping && other.seq == seq && other.clientTs == clientTs;
  }

  @override
  int get hashCode => Object.hash(seq, clientTs);
}

final class VideoMeta extends RcMessage {
  const VideoMeta({
    required this.epoch,
    required this.width,
    required this.height,
  });

  final int epoch;
  final int width;
  final int height;

  @override
  int get type => 0x81;

  @override
  bool operator ==(Object other) {
    return other is VideoMeta &&
        other.epoch == epoch &&
        other.width == width &&
        other.height == height;
  }

  @override
  int get hashCode => Object.hash(epoch, width, height);
}

final class ClipboardUpdate extends RcMessage {
  const ClipboardUpdate({required this.text});

  final String text;

  @override
  int get type => 0x82;

  @override
  bool operator ==(Object other) {
    return other is ClipboardUpdate && other.text == text;
  }

  @override
  int get hashCode => text.hashCode;
}

final class Ack extends RcMessage {
  const Ack({required this.seq, required this.status});

  final int seq;
  final int status;

  @override
  int get type => 0x83;

  @override
  bool operator ==(Object other) {
    return other is Ack && other.seq == seq && other.status == status;
  }

  @override
  int get hashCode => Object.hash(seq, status);
}

final class RcError extends RcMessage {
  const RcError({required this.seq, required this.code});

  final int seq;
  final String code;

  @override
  int get type => 0x84;

  @override
  bool operator ==(Object other) {
    return other is RcError && other.seq == seq && other.code == code;
  }

  @override
  int get hashCode => Object.hash(seq, code);
}

final class SessionEnded extends RcMessage {
  const SessionEnded({required this.reason});

  final String reason;

  @override
  int get type => 0x85;

  @override
  bool operator ==(Object other) {
    return other is SessionEnded && other.reason == reason;
  }

  @override
  int get hashCode => reason.hashCode;
}

final class Pong extends RcMessage {
  const Pong({required this.seq, required this.clientTs});

  final int seq;
  final int clientTs;

  @override
  int get type => 0x88;

  @override
  bool operator ==(Object other) {
    return other is Pong && other.seq == seq && other.clientTs == clientTs;
  }

  @override
  int get hashCode => Object.hash(seq, clientTs);
}

final class RcProtocolException implements Exception {
  const RcProtocolException(this.message);

  final String message;

  @override
  String toString() => 'RcProtocolException: $message';
}
