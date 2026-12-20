import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'package:redroid_mobile/core/http/api_error.dart';
import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/core/http/platform_http.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/core/server/server_profile.dart';
import 'package:redroid_mobile/l10n/l10n_active.dart';

sealed class ToolResult<T> {}

final class ToolOk<T> extends ToolResult<T> {
  ToolOk(this.value);

  final T value;
}

final class ToolFailed<T> extends ToolResult<T> {
  ToolFailed(this.code);

  final String code;
}

class ControlWsClient {
  ControlWsClient({
    required this.open,
    this.ackTimeout = const Duration(seconds: 15),
    String Function()? nextId,
  }) : _nextId = nextId ?? _messageId;

  final Future<WebSocket> Function() open;
  final Duration ackTimeout;
  final String Function() _nextId;

  WebSocket? _socket;
  bool _ready = false;
  bool closed = false;
  int _sequence = 0;
  final List<Map<String, Object?>> _queued = <Map<String, Object?>>[];
  final Map<String, Completer<ToolResult<Map<String, Object?>>>> _waiters =
      <String, Completer<ToolResult<Map<String, Object?>>>>{};

  Future<void> connect() async {
    final WebSocket socket = await open();
    _socket = socket;
    socket.listen(
      _onData,
      onDone: () => _failAll('TOOL_CHANNEL_CLOSED'),
      onError: (Object _) => _failAll('TOOL_CHANNEL_CLOSED'),
    );
  }

  /// [timeout] overrides [ackTimeout]: an install is acknowledged only once
  /// `pm install` finishes.
  Future<ToolResult<Map<String, Object?>>> send(
    String type,
    Map<String, Object?> payload, {
    Duration? timeout,
  }) {
    if (closed || _socket == null) {
      return Future<ToolResult<Map<String, Object?>>>.value(
        ToolFailed<Map<String, Object?>>('TOOL_CHANNEL_CLOSED'),
      );
    }
    _sequence += 1;
    final String id = _nextId();
    final Map<String, Object?> frame = <String, Object?>{
      'version': 1,
      'id': id,
      'sequence': _sequence,
      'type': type,
      'payload': payload,
    };
    final Completer<ToolResult<Map<String, Object?>>> waiter =
        Completer<ToolResult<Map<String, Object?>>>();
    _waiters[id] = waiter;
    if (_ready) {
      _socket!.add(jsonEncode(frame));
    } else {
      _queued.add(frame);
    }
    return waiter.future.timeout(
      timeout ?? ackTimeout,
      onTimeout: () {
        _waiters.remove(id);
        _queued.removeWhere((Map<String, Object?> frame) => frame['id'] == id);
        return ToolFailed<Map<String, Object?>>('TOOL_ACK_TIMEOUT');
      },
    );
  }

  Future<void> close() async {
    _failAll('TOOL_CHANNEL_CLOSED');
    final WebSocket? socket = _socket;
    _socket = null;
    await socket?.close();
  }

  void _onData(Object? data) {
    final Object? decoded = jsonDecode('$data');
    if (decoded is! Map) return;
    final Map<String, Object?> message = Map<String, Object?>.from(decoded);
    if (message['type'] == 'session.ready') {
      _ready = true;
      final WebSocket? socket = _socket;
      if (socket == null) return;
      for (final Map<String, Object?> frame in _queued) {
        socket.add(jsonEncode(frame));
      }
      _queued.clear();
      return;
    }
    final Object? replyTo = message['replyTo'];
    if (replyTo is! String) return;
    final Completer<ToolResult<Map<String, Object?>>>? waiter = _waiters.remove(
      replyTo,
    );
    if (waiter == null || waiter.isCompleted) return;
    if (message['type'] == 'command.ack') {
      final Object? payload = message['payload'];
      waiter.complete(
        ToolOk<Map<String, Object?>>(
          payload is Map
              ? Map<String, Object?>.from(payload)
              : <String, Object?>{},
        ),
      );
      return;
    }
    if (message['type'] == 'command.error') {
      final Object? error = message['error'];
      final Object? code = error is Map ? error['code'] : null;
      waiter.complete(
        ToolFailed<Map<String, Object?>>(
          code is String && code.isNotEmpty ? code : 'STF_COMMAND_FAILED',
        ),
      );
    }
  }

  void _failAll(String code) {
    closed = true;
    _ready = false;
    _queued.clear();
    final List<Completer<ToolResult<Map<String, Object?>>>> pending = _waiters
        .values
        .toList();
    _waiters.clear();
    for (final Completer<ToolResult<Map<String, Object?>>> waiter in pending) {
      if (!waiter.isCompleted) {
        waiter.complete(ToolFailed<Map<String, Object?>>(code));
      }
    }
  }
}

String _messageId() {
  final Random random = Random.secure();
  final StringBuffer buffer = StringBuffer('msg_');
  for (int i = 0; i < 32; i++) {
    buffer.write(random.nextInt(16).toRadixString(16));
  }
  return buffer.toString();
}

Uri controlWsUri(Uri origin, String sessionId, String ticket) {
  return origin.replace(
    scheme: origin.scheme == 'https' ? 'wss' : 'ws',
    path: '/ws/v1/control/$sessionId',
    queryParameters: <String, String>{'ticket': ticket},
  );
}

/// A one-time control ticket for [capabilities] (at least one); the platform
/// caps them by the user's permissions.
Future<String> issueControlTicket({
  required SessionClient client,
  required String sessionId,
  required List<String> capabilities,
}) async {
  final http.Response response = await client.send(
    method: 'POST',
    path: '/api/v1/control-sessions/$sessionId/ticket',
    jsonBody: <String, Object?>{'capabilities': capabilities},
  );
  if (response.statusCode != 201 && response.statusCode != 200) {
    throw exceptionForResponse(L10n.active, response);
  }
  final Map<String, Object?> body = jsonMap(decodeJson(response.body));
  return requiredString(jsonMap(body['data']), 'value');
}

Future<ControlWsClient> openControlWs({
  required SessionClient client,
  required ServerProfile profile,
  required String sessionId,
  required List<String> capabilities,
  Uint8List? anchorPem,
}) async {
  final String ticket = await issueControlTicket(
    client: client,
    sessionId: sessionId,
    capabilities: capabilities,
  );
  final HttpClient httpClient = PlatformHttp.forProfile(
    profile,
    anchorPem: anchorPem,
  );
  final ControlWsClient socket = ControlWsClient(
    open: () {
      return WebSocket.connect(
        controlWsUri(profile.origin, sessionId, ticket).toString(),
        protocols: <String>['redroid-control-v1'],
        headers: <String, String>{
          'Authorization': 'Bearer ${client.credentials.sessionToken ?? ''}',
        },
        customClient: httpClient,
      );
    },
  );
  await socket.connect();
  return socket;
}
