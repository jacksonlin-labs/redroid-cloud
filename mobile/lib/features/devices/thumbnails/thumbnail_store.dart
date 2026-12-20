import 'dart:io';
import 'dart:typed_data';

const int thumbnailCountCap = 50;
const int thumbnailByteCap = 20 * 1024 * 1024;

class ThumbnailStore {
  ThumbnailStore({
    required this.root,
    this.maxCount = thumbnailCountCap,
    this.maxBytes = thumbnailByteCap,
  });

  final Directory root;
  final int maxCount;
  final int maxBytes;

  Directory directoryFor(String profileId) {
    return Directory('${root.path}/thumbs/$profileId');
  }

  Future<void> save({
    required String profileId,
    required String instanceId,
    required Uint8List jpeg,
    required DateTime capturedAt,
    required bool blockScreenCapture,
  }) async {
    final Directory dir = directoryFor(profileId);
    if (blockScreenCapture) {
      await deleteProfile(profileId);
      return;
    }
    await dir.create(recursive: true);
    final File image = File('${dir.path}/$instanceId.jpg');
    final File meta = File('${dir.path}/$instanceId.meta');
    await image.writeAsBytes(jpeg, flush: true);
    await meta.writeAsString(capturedAt.toUtc().toIso8601String(), flush: true);
    await _trim(dir);
  }

  Future<void> deleteProfile(String profileId) async {
    final Directory dir = directoryFor(profileId);
    if (dir.existsSync()) await dir.delete(recursive: true);
  }

  Map<String, String> pathsFor(String profileId) {
    final Directory dir = directoryFor(profileId);
    if (!dir.existsSync()) return const <String, String>{};
    final Map<String, String> paths = <String, String>{};
    for (final FileSystemEntity entity in dir.listSync()) {
      if (entity is! File || !entity.path.endsWith('.jpg')) continue;
      final String name = entity.uri.pathSegments.last;
      final String id = name.substring(0, name.length - 4);
      paths[id] = entity.path;
    }
    return paths;
  }

  /// When each thumbnail was taken, i.e. when this App last streamed that
  /// device.
  Map<String, DateTime> capturedAtFor(String profileId) {
    return <String, DateTime>{
      for (final _Thumb thumb in _read(directoryFor(profileId)))
        thumb.image.uri.pathSegments.last.replaceAll('.jpg', ''):
            thumb.capturedAt,
    };
  }

  Future<void> _trim(Directory dir) async {
    final List<_Thumb> thumbs = _read(dir);
    thumbs.sort((_Thumb a, _Thumb b) => a.capturedAt.compareTo(b.capturedAt));
    int bytes = 0;
    for (final _Thumb thumb in thumbs) {
      bytes += thumb.bytes;
    }
    while (thumbs.length > maxCount || bytes > maxBytes) {
      if (thumbs.isEmpty) return;
      final _Thumb oldest = thumbs.removeAt(0);
      bytes -= oldest.bytes;
      if (oldest.image.existsSync()) await oldest.image.delete();
      if (oldest.meta.existsSync()) await oldest.meta.delete();
    }
  }

  List<_Thumb> _read(Directory dir) {
    final List<_Thumb> thumbs = <_Thumb>[];
    if (!dir.existsSync()) return thumbs;
    for (final FileSystemEntity entity in dir.listSync()) {
      if (entity is! File || !entity.path.endsWith('.jpg')) continue;
      final String name = entity.uri.pathSegments.last;
      final String id = name.substring(0, name.length - 4);
      final File meta = File('${dir.path}/$id.meta');
      final String raw = meta.existsSync() ? meta.readAsStringSync() : '';
      thumbs.add(
        _Thumb(
          image: entity,
          meta: meta,
          bytes:
              entity.lengthSync() + (meta.existsSync() ? meta.lengthSync() : 0),
          capturedAt:
              DateTime.tryParse(raw) ?? DateTime.fromMillisecondsSinceEpoch(0),
        ),
      );
    }
    return thumbs;
  }
}

class _Thumb {
  const _Thumb({
    required this.image,
    required this.meta,
    required this.bytes,
    required this.capturedAt,
  });

  final File image;
  final File meta;
  final int bytes;
  final DateTime capturedAt;
}
