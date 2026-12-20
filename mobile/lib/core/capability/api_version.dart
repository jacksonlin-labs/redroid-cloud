import 'package:redroid_mobile/core/capability/capabilities.dart';
import 'package:redroid_mobile/features/me/update/app_update.dart';

/// 404 is a 0.7 platform. A newer apiVersion keeps the fields this client
/// already understands and drops the rest.
Capabilities negotiateApi({
  required int statusCode,
  required Map<String, Object?> body,
}) {
  if (statusCode == 404) {
    return Capabilities(apiVersion: 1, compatibleMode: true);
  }
  final MobileConfig config = MobileConfig.fromJson(body);
  return Capabilities(
    apiVersion: config.apiVersion,
    features: config.features,
    controlCapabilities: config.controlCapabilities,
    compatibleMode: config.compatibleMode,
  );
}
