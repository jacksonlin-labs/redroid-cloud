import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';

import 'package:redroid_mobile/core/theme/tokens.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

/// The bridge's answer to an upload: status and body.
class UploadReply {
  const UploadReply(this.status, this.body);

  final int status;
  final String body;
}

/// A refused or failed upload, with the bridge's stable error code.
class UploadFailed implements Exception {
  const UploadFailed(this.code);

  final String code;

  @override
  String toString() => 'UploadFailed($code)';
}

abstract class UploadBody {
  set contentLength(int value);
  void add(List<int> chunk);
  void abort();
  Future<UploadReply> close();
}

class HttpUploadBody implements UploadBody {
  HttpUploadBody(this.request);

  final HttpClientRequest request;

  @override
  set contentLength(int value) => request.contentLength = value;

  @override
  void add(List<int> chunk) => request.add(chunk);

  @override
  void abort() => request.abort();

  @override
  Future<UploadReply> close() async {
    final HttpClientResponse response = await request.close();
    return UploadReply(response.statusCode, await utf8.decodeStream(response));
  }
}

/// `data` of a 2xx bridge reply; otherwise [UploadFailed] with `error.code`.
Map<String, Object?> uploadReplyData(UploadReply reply) {
  Object? decoded;
  try {
    decoded = reply.body.isEmpty ? null : jsonDecode(reply.body);
  } on FormatException {
    decoded = null;
  }
  final Map<String, Object?> json = decoded is Map
      ? Map<String, Object?>.from(decoded)
      : <String, Object?>{};
  if (reply.status < 200 || reply.status > 299) {
    final Object? error = json['error'];
    final Object? code = error is Map ? error['code'] : null;
    throw UploadFailed(
      code is String && code.isNotEmpty ? code : 'HTTP_${reply.status}',
    );
  }
  final Object? data = json['data'];
  return data is Map ? Map<String, Object?>.from(data) : <String, Object?>{};
}

class ContentUpload {
  ContentUpload({required this.open});

  final Future<UploadBody> Function({
    required String path,
    required int length,
    required Map<String, String> headers,
  })
  open;

  UploadBody? _body;
  bool _cancelled = false;

  void cancel() {
    _cancelled = true;
    _body?.abort();
  }

  /// Streams [bytes] and returns the reply's `data`, or null when cancelled.
  /// A refusal throws [UploadFailed].
  Future<Map<String, Object?>?> send({
    required String path,
    required String fileName,
    required int length,
    required Stream<List<int>> bytes,
    required void Function(int sent, int total) onProgress,
    String? targetDir,
    bool apk = false,
  }) async {
    if (apk && !fileName.toLowerCase().endsWith('.apk')) {
      throw const FormatException('apk');
    }
    final Map<String, String> headers = <String, String>{
      'x-file-name': Uri.encodeComponent(fileName),
      'content-type': apk
          ? 'application/vnd.android.package-archive'
          : 'application/octet-stream',
    };
    if (targetDir != null) headers['x-target-dir'] = targetDir;
    final UploadBody body = await open(
      path: path,
      length: length,
      headers: headers,
    );
    _body = body;
    body.contentLength = length;
    if (_cancelled) {
      body.abort();
      return null;
    }
    int sent = 0;
    await for (final List<int> chunk in bytes) {
      if (_cancelled) return null;
      if (chunk.isEmpty) continue;
      body.add(chunk);
      sent += chunk.length;
      onProgress(sent, length);
      if (_cancelled) return null;
    }
    if (_cancelled) return null;
    return uploadReplyData(await body.close());
  }
}

String remoteDirFor(String fileName) {
  final String lower = fileName.toLowerCase();
  if (lower.endsWith('.jpg') ||
      lower.endsWith('.jpeg') ||
      lower.endsWith('.png') ||
      lower.endsWith('.mp4') ||
      lower.endsWith('.webp')) {
    return '/sdcard/DCIM/Camera';
  }
  return '/sdcard/Download';
}

enum UploadPhase { uploading, installing, done, failed }

/// 02 §5.10 progress sheet: upload % → (installing) → done / failed reason.
class UploadProgressSheet extends StatelessWidget {
  const UploadProgressSheet({
    required this.sent,
    required this.total,
    required this.onCancel,
    this.phase = UploadPhase.uploading,
    this.savedPath,
    this.error,
    this.onClose,
    super.key,
  });

  final int sent;
  final int total;
  final VoidCallback onCancel;
  final UploadPhase phase;
  final String? savedPath;
  final String? error;
  final VoidCallback? onClose;

  @override
  Widget build(BuildContext context) {
    final AppLocalizations l10n = AppLocalizations.of(context);
    final RcPalette palette = RcPalette.of(context);
    final int percent = total == 0 ? 0 : ((sent * 100) / total).floor();
    final String title = switch (phase) {
      UploadPhase.uploading => l10n.toolUploadPercent(percent),
      UploadPhase.installing => l10n.toolInstalling,
      UploadPhase.done =>
        savedPath == null ? l10n.toolInstalled : l10n.toolSavedTo(savedPath!),
      UploadPhase.failed => l10n.toolFailed(error ?? ''),
    };
    final bool finished =
        phase == UploadPhase.done || phase == UploadPhase.failed;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(RcSpace.x4),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            Row(
              children: <Widget>[
                if (phase == UploadPhase.done)
                  Icon(Icons.check_circle, color: palette.success)
                else if (phase == UploadPhase.failed)
                  Icon(Icons.error, color: palette.danger),
                if (finished) const SizedBox(width: RcSpace.x2),
                Expanded(
                  child: Text(
                    key: const Key('upload-percent'),
                    title,
                    style: RcType.body.copyWith(color: palette.textPrimary),
                  ),
                ),
              ],
            ),
            const SizedBox(height: RcSpace.x3),
            if (!finished)
              LinearProgressIndicator(
                value: phase == UploadPhase.installing || total == 0
                    ? null
                    : sent / total,
              ),
            const SizedBox(height: RcSpace.x2),
            if (finished)
              TextButton(
                key: const Key('upload-close'),
                onPressed: onClose ?? onCancel,
                child: Text(MaterialLocalizations.of(context).closeButtonLabel),
              )
            else if (phase == UploadPhase.uploading)
              TextButton(
                key: const Key('upload-cancel'),
                onPressed: onCancel,
                child: Text(l10n.moreCancel),
              ),
          ],
        ),
      ),
    );
  }
}
