import 'dart:async';

import 'package:flutter/widgets.dart';

/// Polls while the app is in the foreground and stops when [active] is false.
class InboxPoll extends StatefulWidget {
  const InboxPoll({
    required this.active,
    required this.onTick,
    required this.child,
    this.interval = const Duration(seconds: 30),
    super.key,
  });

  final bool active;
  final VoidCallback onTick;
  final Widget child;
  final Duration interval;

  @override
  State<InboxPoll> createState() => _InboxPollState();
}

class _InboxPollState extends State<InboxPoll> {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _sync();
  }

  @override
  void didUpdateWidget(InboxPoll oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active != widget.active ||
        oldWidget.interval != widget.interval) {
      _sync();
    }
  }

  void _sync() {
    _timer?.cancel();
    _timer = null;
    if (!widget.active) return;
    widget.onTick();
    _timer = Timer.periodic(widget.interval, (Timer timer) => widget.onTick());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
