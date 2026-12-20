class ClipboardLog {
  final List<String> items = <String>[];

  void add(String text) {
    final String trimmed = text.trim();
    if (trimmed.isEmpty) return;
    items.remove(trimmed);
    items.insert(0, trimmed);
    if (items.length > 10) items.removeRange(10, items.length);
  }
}
