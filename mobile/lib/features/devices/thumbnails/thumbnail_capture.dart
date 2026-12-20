import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';

import 'package:redroid_mobile/core/diagnostics/rc_log.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_codec.dart';
import 'package:redroid_mobile/features/devices/thumbnails/thumbnail_store.dart';
import 'package:redroid_mobile/features/session/session_machine.dart';

const Duration thumbnailCaptureLimit = Duration(milliseconds: 300);

bool shouldCaptureThumbnail(SessionPhase from, SessionPhase to) {
  if (from != SessionPhase.streaming) return false;
  return to == SessionPhase.held ||
      to == SessionPhase.idle ||
      to == SessionPhase.ended ||
      to == SessionPhase.releasing;
}

/// Takes one frame and gives up on failure or timeout. Never throws.
Future<void> saveThumbnail({
  required Future<Uint8List?> Function() capture,
  required ThumbnailStore store,
  required String profileId,
  required String instanceId,
  required bool blockScreenCapture,
  required DateTime capturedAt,
  Duration timeout = thumbnailCaptureLimit,
}) async {
  if (blockScreenCapture) {
    await store.deleteProfile(profileId);
    return;
  }
  final Uint8List? png = await captureThumbnailFrame(capture, timeout: timeout);
  if (png == null) return;
  final Uint8List? jpeg = encodeThumbnailJpeg(png);
  if (jpeg == null) return;
  await store.save(
    profileId: profileId,
    instanceId: instanceId,
    jpeg: jpeg,
    capturedAt: capturedAt,
    blockScreenCapture: false,
  );
}

/// Grabs one frame, giving up after [timeout]. Call it before the peer is
/// closed: a release or hold tears the stream down right after, and a grab
/// still in flight then fails (C13 never saved a thumbnail because of that).
Future<Uint8List?> captureThumbnailFrame(
  Future<Uint8List?> Function() capture, {
  Duration timeout = thumbnailCaptureLimit,
}) async {
  try {
    return await capture().timeout(timeout);
  } on TimeoutException {
    RcLog.write('thumbnail.capture timeout=${timeout.inMilliseconds}ms');
    return null;
  } on Object catch (error) {
    RcLog.write('thumbnail.capture failed ${error.runtimeType}');
    return null;
  }
}

ThumbnailStore? _openStore;

Future<ThumbnailStore?> openThumbnailStore() async {
  final ThumbnailStore? cached = _openStore;
  if (cached != null) return cached;
  try {
    final Directory root = await getApplicationSupportDirectory();
    final ThumbnailStore store = ThumbnailStore(root: root);
    _openStore = store;
    return store;
  } on MissingPluginException {
    return null;
  }
}

Future<void> purgeProfileThumbnails(String? profileId) async {
  if (profileId == null || profileId.isEmpty) return;
  final ThumbnailStore? store = await openThumbnailStore();
  if (store == null) return;
  await store.deleteProfile(profileId);
}
