import 'package:redroid_mobile/l10n/app_localizations.dart';

const int passwordMinLength = 8;
const int passwordMaxLength = 256;

String? passwordChangeError(
  AppLocalizations l10n, {
  required String current,
  required String next,
  required String confirm,
}) {
  if (next.isEmpty) return null;
  if (next.length < passwordMinLength || next.length > passwordMaxLength) {
    return l10n.passwordTooShort;
  }
  if (current.isNotEmpty && next == current) return l10n.passwordUnchanged;
  if (confirm.isNotEmpty && next != confirm) return l10n.passwordMismatch;
  return null;
}

bool passwordChangeReady({
  required String current,
  required String next,
  required String confirm,
}) {
  if (next.length < passwordMinLength || next.length > passwordMaxLength) {
    return false;
  }
  if (current.isNotEmpty && next == current) return false;
  return next == confirm;
}
