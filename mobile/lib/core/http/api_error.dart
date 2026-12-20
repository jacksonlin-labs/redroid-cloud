import 'dart:io';

import 'package:http/http.dart' as http;

import 'package:redroid_mobile/core/http/json_body.dart';
import 'package:redroid_mobile/l10n/app_localizations.dart';

class ApiCallException implements Exception {
  ApiCallException(this.message, {this.code, this.statusCode});

  final String message;
  final String? code;
  final int? statusCode;
}

String messageForApiCode(
  AppLocalizations l10n,
  String? code, {
  Map<String, Object?>? details,
}) {
  switch (code) {
    case 'AUTH_INVALID_CREDENTIALS':
    case 'INVALID_CREDENTIALS':
      return l10n.apiInvalidCredentials;
    case 'AUTH_PASSWORD_CHANGE_REQUIRED':
      return l10n.apiPasswordChangeRequired;
    case 'MOBILE_NOT_PERMITTED':
      return l10n.apiNotPermitted;
    case 'CONTROL_SESSION_ACTIVE':
      return _occupied(l10n, details);
    case 'AUTOMATION_JOB_ACTIVE':
      return l10n.apiJobActive;
    case 'CAPABILITY_UNSUPPORTED':
      return l10n.apiCapabilityUnsupported;
    case 'STREAM_CAPACITY_EXHAUSTED':
      return l10n.apiCapacityExhausted;
    case 'STREAM_START_TIMEOUT':
      return l10n.apiStreamTimeout;
    case 'ADB_TARGET_REJECTED':
    case 'DEVICE_UNAVAILABLE':
      return l10n.apiDeviceUnavailable;
    case 'CONTROL_SESSION_NOT_ACTIVE':
    case 'CONTROL_SESSION_RELEASED':
    case 'released':
      return l10n.apiReleased;
    case 'hold-expired':
      return l10n.apiHoldExpired;
    case 'reconnect-exhausted':
      return l10n.apiReconnectExhausted;
    case 'SCRCPY_EXITED':
      return l10n.apiScrcpyExited;
    case 'BACKPRESSURE_LIMIT':
      return l10n.apiBackpressure;
    case 'GATEWAY_SHUTDOWN':
      return l10n.apiGatewayShutdown;
    case 'CONTROL_SESSION_REVOKED':
      return l10n.apiRevoked;
    case 'TRUST_FINGERPRINT_MISMATCH':
      return l10n.trustFingerprintMismatch;
    case 'MOBILE_PAIRING_INVALID':
      return l10n.apiPairingInvalid;
    case 'MOBILE_TRUST_UNAVAILABLE':
      return l10n.apiTrustUnavailable;
    case null:
      return l10n.apiUnknown('UNKNOWN');
    default:
      return l10n.apiUnknown(code);
  }
}

String messageForTransportError(AppLocalizations l10n, Object error) {
  if (error is HandshakeException ||
      error is TlsException ||
      error is CertificateException) {
    return l10n.apiTlsUntrusted;
  }
  return l10n.apiUnreachable;
}

ApiCallException exceptionForResponse(
  AppLocalizations l10n,
  http.Response response,
) {
  String? code;
  Map<String, Object?>? details;
  try {
    final Object? decoded = decodeJson(response.body);
    if (decoded != null) {
      final Map<String, Object?> root = jsonMap(decoded);
      final Object? error = root['error'];
      if (error != null) {
        final Map<String, Object?> body = jsonMap(error);
        final Object? rawCode = body['code'];
        if (rawCode is String && rawCode.isNotEmpty) code = rawCode;
        final Object? rawDetails = body['details'];
        if (rawDetails != null) details = jsonMap(rawDetails);
      }
    }
  } on FormatException {
    code = null;
  }
  return ApiCallException(
    messageForApiCode(l10n, code, details: details),
    code: code,
    statusCode: response.statusCode,
  );
}

String _occupied(AppLocalizations l10n, Map<String, Object?>? details) {
  final Object? user =
      details?['user'] ?? details?['owner'] ?? details?['ownerLabel'];
  if (user is String && user.isNotEmpty) return l10n.apiDeviceOccupied(user);
  return l10n.apiDeviceOccupiedUnknown;
}
