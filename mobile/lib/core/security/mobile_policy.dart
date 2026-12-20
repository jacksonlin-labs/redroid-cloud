class MobilePolicy {
  const MobilePolicy({
    this.requireBiometric = false,
    this.idleLockMinutes,
    this.blockScreenCapture = false,
    this.watermark = false,
  });

  final bool requireBiometric;
  final int? idleLockMinutes;
  final bool blockScreenCapture;
  final bool watermark;
}
