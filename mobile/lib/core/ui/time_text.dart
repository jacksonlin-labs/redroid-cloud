import 'package:redroid_mobile/l10n/app_localizations.dart';

/// 02 §6: under a minute "just now", under an hour "N min ago", today
/// "HH:mm", yesterday "yesterday HH:mm", earlier "M/D".
String relativeTime(AppLocalizations l10n, DateTime when, DateTime now) {
  final DateTime local = when.toLocal();
  final DateTime current = now.toLocal();
  final Duration age = current.difference(local);
  if (age < const Duration(minutes: 1)) return l10n.timeJustNow;
  if (age < const Duration(hours: 1)) return l10n.timeMinutesAgo(age.inMinutes);
  final DateTime today = DateTime(current.year, current.month, current.day);
  final String clock =
      '${local.hour.toString().padLeft(2, '0')}:'
      '${local.minute.toString().padLeft(2, '0')}';
  if (!local.isBefore(today)) return clock;
  if (!local.isBefore(today.subtract(const Duration(days: 1)))) {
    return l10n.timeYesterday(clock);
  }
  return l10n.timeMonthDay(local.month, local.day);
}
