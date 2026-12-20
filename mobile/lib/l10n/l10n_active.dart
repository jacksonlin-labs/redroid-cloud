import 'package:flutter/widgets.dart';

import 'package:redroid_mobile/l10n/app_localizations.dart';

/// Strings for code that runs outside a [BuildContext]. The app assigns the
/// current locale's instance while it builds.
class L10n {
  static AppLocalizations active = lookupAppLocalizations(const Locale('zh'));
}

extension L10nHeaders on AppLocalizations {
  String get acceptLanguage => localeName.startsWith('zh') ? 'zh-CN' : 'en';
}
