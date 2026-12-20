import 'dart:async';

import 'package:flutter/widgets.dart';

class JobRefresh extends StatefulWidget {
  const JobRefresh({
    required this.onTick,
    required this.child,
    this.interval = const Duration(seconds: 5),
    super.key,
  });

  final VoidCallback onTick;
  final Widget child;
  final Duration interval;

  @override
  State<JobRefresh> createState() => _JobRefreshState();
}

class _JobRefreshState extends State<JobRefresh> {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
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
