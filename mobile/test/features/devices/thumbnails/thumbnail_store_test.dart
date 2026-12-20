import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;

import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_capture.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_codec.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_store.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';

void main() {
  test('jpeg keeps the long edge at 480', () {
    final Uint8List png = Uint8List.fromList(
      img.encodePng(img.Image(width: 960, height: 100)),
    );
    final Uint8List? jpeg = encodeThumbnailJpeg(png);
    expect(jpeg, isNotNull);
    final img.Image decoded = img.decodeJpg(jpeg!)!;
    expect(decoded.width, 480);
    expect(decoded.height, 50);
  });

  test('the store keeps 50 thumbs and 20 MB', () {
    expect(thumbnailCountCap, 50);
    expect(thumbnailByteCap, 20 * 1024 * 1024);
  });

  test('the oldest thumb is dropped past the count and byte caps', () async {
    final Directory root = await Directory.systemTemp.createTemp('thumbs');
    final ThumbnailStore store = ThumbnailStore(
      root: root,
      maxCount: 2,
      maxBytes: 20 * 1024 * 1024,
    );
    await _save(store, 'a', DateTime.utc(2026, 1, 1));
    await _save(store, 'b', DateTime.utc(2026, 1, 2));
    await _save(store, 'c', DateTime.utc(2026, 1, 3));
    expect(store.pathsFor('p').keys, <String>{'b', 'c'});

    final ThumbnailStore tight = ThumbnailStore(
      root: root,
      maxCount: 50,
      maxBytes: 80,
    );
    await tight.save(
      profileId: 'q',
      instanceId: 'old',
      jpeg: Uint8List(40),
      capturedAt: DateTime.utc(2026, 1, 1),
      blockScreenCapture: false,
    );
    await tight.save(
      profileId: 'q',
      instanceId: 'new',
      jpeg: Uint8List(40),
      capturedAt: DateTime.utc(2026, 1, 2),
      blockScreenCapture: false,
    );
    expect(tight.pathsFor('q').keys, <String>{'new'});
    await root.delete(recursive: true);
  });

  test('blockScreenCapture deletes saved thumbs and stores nothing', () async {
    final Directory root = await Directory.systemTemp.createTemp('thumbs');
    final ThumbnailStore store = ThumbnailStore(root: root);
    await _save(store, 'a', DateTime.utc(2026, 1, 1));
    expect(store.pathsFor('p'), isNotEmpty);
    await store.save(
      profileId: 'p',
      instanceId: 'b',
      jpeg: Uint8List(8),
      capturedAt: DateTime.utc(2026, 1, 2),
      blockScreenCapture: true,
    );
    expect(store.directoryFor('p').existsSync(), isFalse);
    await root.delete(recursive: true);
  });

  test('a slow capture is abandoned and does not block', () async {
    final Directory root = await Directory.systemTemp.createTemp('thumbs');
    final ThumbnailStore store = ThumbnailStore(root: root);
    final Stopwatch watch = Stopwatch()..start();
    await saveThumbnail(
      capture: () => Completer<Uint8List?>().future,
      store: store,
      profileId: 'p',
      instanceId: 'a',
      blockScreenCapture: false,
      capturedAt: DateTime.utc(2026, 1, 1),
      timeout: const Duration(milliseconds: 30),
    );
    watch.stop();
    expect(watch.elapsedMilliseconds, lessThan(500));
    expect(store.pathsFor('p'), isEmpty);
    await root.delete(recursive: true);
  });

  test('only leaving streaming for hold, idle, end, or release captures', () {
    expect(
      shouldCaptureThumbnail(SessionPhase.streaming, SessionPhase.held),
      isTrue,
    );
    expect(
      shouldCaptureThumbnail(SessionPhase.streaming, SessionPhase.idle),
      isTrue,
    );
    expect(
      shouldCaptureThumbnail(SessionPhase.streaming, SessionPhase.ended),
      isTrue,
    );
    expect(
      shouldCaptureThumbnail(SessionPhase.streaming, SessionPhase.releasing),
      isTrue,
    );
    expect(
      shouldCaptureThumbnail(SessionPhase.streaming, SessionPhase.reconnecting),
      isFalse,
    );
    expect(
      shouldCaptureThumbnail(SessionPhase.held, SessionPhase.ended),
      isFalse,
    );
  });
}

Future<void> _save(ThumbnailStore store, String id, DateTime at) {
  return store.save(
    profileId: 'p',
    instanceId: id,
    jpeg: Uint8List(16),
    capturedAt: at,
    blockScreenCapture: false,
  );
}
