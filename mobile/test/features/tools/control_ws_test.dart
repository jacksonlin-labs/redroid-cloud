import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:redroid_mobile/core/config.dart';
import 'package:redroid_mobile/core/http/session_client.dart';
import 'package:redroid_mobile/features/auth/renewal.dart';
import 'package:redroid_mobile/features/auth/secure_store.dart';
import 'package:redroid_mobile/features/tools/control_ws.dart';

void main() {
  // The platform requires at least one capability; the App used to post no
  // body, got a 500, and every tool reported "channel closed" on the LAN.
  test('a tool ticket asks for its capabilities', () async {
    Map<String, Object?>? body;
    final SessionClient client = SessionClient(
      httpClient: MockClient((http.Request request) async {
        expect(request.url.path, '/api/v1/control-sessions/s-1/ticket');
        body = jsonDecode(request.body) as Map<String, Object?>;
        return http.Response(
          '{"data":{"value":"ticket-1","expiresAt":"2026-09-28T00:00:00Z"}}',
          201,
          headers: <String, String>{'content-type': 'application/json'},
        );
      }),
      store: _NoStore(),
      credentials: SessionCredentials(baseUrl: defaultPlatformBaseUrl)
        ..sessionToken = 'session-token-value-0123456789abcdef',
      now: () => DateTime.utc(2026, 9, 28),
      phase: () => RenewalPhase.idle,
    );

    final String ticket = await issueControlTicket(
      client: client,
      sessionId: 's-1',
      capabilities: <String>['apps.list', 'apps.install'],
    );

    expect(ticket, 'ticket-1');
    expect(body, <String, Object?>{
      'capabilities': <Object?>['apps.list', 'apps.install'],
    });
  });

  test('a command waits for session.ready before it is written', () async {
    final _FakeSocket server = await _FakeSocket.bind();
    addTearDown(server.close);
    final ControlWsClient client = ControlWsClient(
      open: () => WebSocket.connect(server.url),
    );
    await client.connect();

    final Future<ToolResult<Map<String, Object?>>> pending = client.send(
      'device.reboot',
      <String, Object?>{'confirm': 'ANDROID_REBOOT'},
    );
    await Future<void>.delayed(const Duration(milliseconds: 30));
    expect(server.received, isEmpty);

    server.send(<String, Object?>{'type': 'session.ready', 'payload': {}});
    await Future<void>.delayed(const Duration(milliseconds: 30));
    expect(server.received, hasLength(1));
    final Map<String, Object?> frame =
        jsonDecode(server.received.single) as Map<String, Object?>;
    expect(frame['version'], 1);
    expect(frame['type'], 'device.reboot');
    expect(frame['sequence'], 1);
    expect(frame['payload'], <String, Object?>{'confirm': 'ANDROID_REBOOT'});
    expect(frame['id'], matches(RegExp(r'^msg_[A-Za-z0-9_-]{8,96}$')));

    server.send(<String, Object?>{
      'type': 'command.ack',
      'replyTo': frame['id'],
      'payload': <String, Object?>{'phase': 'accepted'},
    });
    final ToolResult<Map<String, Object?>> result = await pending;
    expect(result, isA<ToolOk<Map<String, Object?>>>());
    await client.close();
  });

  test('an ack that never arrives fails after the timeout', () async {
    final _FakeSocket server = await _FakeSocket.bind();
    addTearDown(server.close);
    final ControlWsClient client = ControlWsClient(
      open: () => WebSocket.connect(server.url),
      ackTimeout: const Duration(milliseconds: 40),
    );
    await client.connect();
    server.send(<String, Object?>{'type': 'session.ready'});
    await Future<void>.delayed(const Duration(milliseconds: 20));
    final ToolResult<Map<String, Object?>> result = await client.send(
      'url.open',
      <String, Object?>{'url': 'https://example.com', 'browser': null},
    );
    expect(result, isA<ToolFailed<Map<String, Object?>>>());
    expect(
      (result as ToolFailed<Map<String, Object?>>).code,
      'TOOL_ACK_TIMEOUT',
    );
    await client.close();
  });

  test('a closed socket answers TOOL_CHANNEL_CLOSED', () async {
    final _FakeSocket server = await _FakeSocket.bind();
    addTearDown(server.close);
    final ControlWsClient client = ControlWsClient(
      open: () => WebSocket.connect(server.url),
    );
    await client.connect();
    server.send(<String, Object?>{'type': 'session.ready'});
    await Future<void>.delayed(const Duration(milliseconds: 20));
    final Future<ToolResult<Map<String, Object?>>> pending = client.send(
      'device.reboot',
      <String, Object?>{'confirm': 'ANDROID_REBOOT'},
    );
    await server.drop();
    final ToolResult<Map<String, Object?>> closed = await pending;
    expect(
      (closed as ToolFailed<Map<String, Object?>>).code,
      'TOOL_CHANNEL_CLOSED',
    );
    final ToolResult<Map<String, Object?>> again = await client.send(
      'url.open',
      <String, Object?>{'url': 'https://example.com', 'browser': null},
    );
    expect(
      (again as ToolFailed<Map<String, Object?>>).code,
      'TOOL_CHANNEL_CLOSED',
    );
  });
}

class _FakeSocket {
  _FakeSocket(this._server, this.url);

  final HttpServer _server;
  final String url;
  final List<String> received = <String>[];
  WebSocket? _socket;

  static Future<_FakeSocket> bind() async {
    final HttpServer server = await HttpServer.bind(
      InternetAddress.loopbackIPv4,
      0,
    );
    final _FakeSocket fake = _FakeSocket(
      server,
      'ws://127.0.0.1:${server.port}',
    );
    server.listen((HttpRequest request) async {
      final WebSocket socket = await WebSocketTransformer.upgrade(request);
      fake._socket = socket;
      socket.listen((Object? data) {
        fake.received.add('$data');
      });
    });
    return fake;
  }

  void send(Map<String, Object?> message) {
    _socket?.add(jsonEncode(message));
  }

  Future<void> drop() async {
    await _socket?.close();
    await Future<void>.delayed(const Duration(milliseconds: 30));
  }

  Future<void> close() async {
    await _socket?.close();
    await _server.close(force: true);
  }
}

class _NoStore implements SecureStore {
  @override
  Future<void> delete(String key) async {}

  @override
  Future<String?> read(String key) async => null;

  @override
  Future<void> write(String key, String value) async {}
}
