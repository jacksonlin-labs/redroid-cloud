import 'dart:async';

import 'package:flutter_test/flutter_test.dart';

import 'package:redroid_mobile/features/tools/file_upload.dart';

void main() {
  test('upload progress only moves forward', () async {
    final _MemoryBody body = _MemoryBody();
    final ContentUpload upload = ContentUpload(
      open:
          ({
            required String path,
            required int length,
            required Map<String, String> headers,
          }) async {
            expect(headers['content-type'], 'application/octet-stream');
            expect(headers.containsKey('origin'), isFalse);
            return body;
          },
    );
    final List<int> sent = <int>[];
    final Map<String, Object?>? data = await upload.send(
      path: '/bridge/v1/control/session/file',
      fileName: 'shot.jpg',
      length: 4,
      bytes: Stream<List<int>>.fromIterable(<List<int>>[
        <int>[1],
        <int>[2, 3],
        <int>[4],
      ]),
      onProgress: (int done, int total) => sent.add(done),
      targetDir: remoteDirFor('shot.jpg'),
    );
    expect(sent, <int>[1, 3, 4]);
    expect(data?['path'], '/sdcard/DCIM/Camera/shot.jpg');
    expect(body.lengthBytes, 4);
    expect(body.closed, isTrue);
    expect(remoteDirFor('shot.jpg'), '/sdcard/DCIM/Camera');
  });

  test('cancel aborts the request', () async {
    final _MemoryBody body = _MemoryBody();
    final ContentUpload upload = ContentUpload(
      open: ({
        required String path,
        required int length,
        required Map<String, String> headers,
      }) async => body,
    );
    final StreamController<List<int>> chunks = StreamController<List<int>>();
    final Future<void> running = upload.send(
      path: '/file',
      fileName: 'a.bin',
      length: 3,
      bytes: chunks.stream,
      onProgress: (int sent, int total) {
        if (sent == 1) upload.cancel();
      },
    );
    chunks.add(<int>[1]);
    await running;
    expect(body.aborts, 1);
    expect(body.closed, isFalse);
    await chunks.close();
  });

  test(
    'a file that is not an apk is refused before anything is sent',
    () async {
      bool opened = false;
      final ContentUpload upload = ContentUpload(
        open:
            ({
              required String path,
              required int length,
              required Map<String, String> headers,
            }) async {
              opened = true;
              return _MemoryBody();
            },
      );
      await expectLater(
        upload.send(
          path: '/bridge/v1/control/session/apk',
          fileName: 'notes.txt',
          length: 1,
          bytes: Stream<List<int>>.fromIterable(<List<int>>[
            <int>[1],
          ]),
          onProgress: (int sent, int total) {},
          apk: true,
        ),
        throwsFormatException,
      );
      expect(opened, isFalse);
    },
  );

  // The LAN bridge answered 502 while the sheet sat on "Uploading 100%":
  // the reply was never read.
  test('a refused upload throws the bridge error code', () async {
    final ContentUpload upload = ContentUpload(
      open:
          ({
            required String path,
            required int length,
            required Map<String, String> headers,
          }) async => _MemoryBody(
            reply: const UploadReply(
              502,
              '{"error":{"code":"STF_COMMAND_FAILED","message":"APK 上传失败"}}',
            ),
          ),
    );
    await expectLater(
      upload.send(
        path: '/bridge/v1/control/session/apk',
        fileName: 'probe.apk',
        length: 1,
        bytes: Stream<List<int>>.fromIterable(<List<int>>[
          <int>[1],
        ]),
        onProgress: (int sent, int total) {},
        apk: true,
      ),
      throwsA(
        isA<UploadFailed>().having(
          (UploadFailed error) => error.code,
          'code',
          'STF_COMMAND_FAILED',
        ),
      ),
    );
  });

  test('an apk upload hands back the uploadRef', () async {
    final ContentUpload upload = ContentUpload(
      open:
          ({
            required String path,
            required int length,
            required Map<String, String> headers,
          }) async {
            expect(
              headers['content-type'],
              'application/vnd.android.package-archive',
            );
            return _MemoryBody(
              reply: const UploadReply(
                201,
                '{"data":{"uploadRef":"up_1","size":1,"state":"uploaded"}}',
              ),
            );
          },
    );
    final Map<String, Object?>? data = await upload.send(
      path: '/bridge/v1/control/session/apk',
      fileName: 'probe.apk',
      length: 1,
      bytes: Stream<List<int>>.fromIterable(<List<int>>[
        <int>[1],
      ]),
      onProgress: (int sent, int total) {},
      apk: true,
    );
    expect(data?['uploadRef'], 'up_1');
  });
}

class _MemoryBody implements UploadBody {
  _MemoryBody({
    this.reply = const UploadReply(
      201,
      '{"data":{"path":"/sdcard/DCIM/Camera/shot.jpg","size":4,"state":"uploaded"}}',
    ),
  });

  final UploadReply reply;
  int lengthBytes = 0;
  int aborts = 0;
  bool closed = false;

  @override
  set contentLength(int value) => lengthBytes = value;

  @override
  void add(List<int> chunk) {}

  @override
  void abort() => aborts += 1;

  @override
  Future<UploadReply> close() async {
    closed = true;
    return reply;
  }
}
