import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'client.dart';

class RemotePage extends StatefulWidget {
  const RemotePage({super.key, required this.client, required this.visible});
  final CompanionClient client;
  final bool visible;
  @override
  State<RemotePage> createState() => _RemotePageState();
}

class _RemotePageState extends State<RemotePage> {
  Timer? timer;
  Map<String, dynamic> player = {};
  bool polling = false;
  String? error;
  double? dragging;
  double? changingVolume;

  @override
  void initState() {
    super.initState();
    schedule();
  }

  @override
  void didUpdateWidget(RemotePage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.visible != oldWidget.visible) schedule();
  }

  void schedule() {
    timer?.cancel();
    if (!widget.visible) return;
    unawaited(refresh());
    timer = Timer.periodic(const Duration(seconds: 1), (_) => refresh());
  }

  Future<void> refresh() async {
    if (polling || !mounted) return;
    polling = true;
    try {
      final status = await widget.client.get('/player');
      if (mounted) {
        setState(() {
          player = status;
          error = null;
        });
      }
    } catch (exception) {
      if (mounted) setState(() => error = exception.toString());
    } finally {
      polling = false;
    }
  }

  Future<void> control(String action, [double? value]) async {
    try {
      await widget.client.post('/player/control', {
        'action': action,
        'value': value,
      });
      await refresh();
    } catch (exception) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(exception.toString())));
      }
    }
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  String time(double seconds) {
    final n = seconds.floor().clamp(0, 86400);
    return [
      (n ~/ 60).toString(),
      (n % 60).toString().padLeft(2, '0'),
    ].join(':');
  }

  @override
  Widget build(BuildContext context) {
    if (error != null || player['active'] != true) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.desktop_windows_outlined, size: 36),
              const SizedBox(height: 12),
              Text(error ?? '电脑上还没有影片在播放', textAlign: TextAlign.center),
              TextButton(onPressed: refresh, child: const Text('刷新')),
            ],
          ),
        ),
      );
    }
    final duration = (player['duration'] as num? ?? 0)
        .toDouble()
        .clamp(0.0, 86400.0)
        .toDouble();
    final position = (player['position'] as num? ?? 0).toDouble();
    final volume = (player['volume'] as num? ?? 0).toDouble();
    final shownPosition = (dragging ?? position)
        .clamp(0.0, duration)
        .toDouble();
    final shownVolume = (changingVolume ?? volume).clamp(0.0, 100.0).toDouble();
    return ListView(
      padding: const EdgeInsets.all(22),
      children: [
        const Icon(Icons.monitor_rounded, size: 35),
        const SizedBox(height: 14),
        Text(
          player['title'].toString(),
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.titleLarge,
        ),
        const SizedBox(height: 24),
        Slider(
          max: duration > 0 ? duration : 1,
          value: shownPosition,
          onChanged: duration > 0
              ? (value) => setState(() => dragging = value)
              : null,
          onChangeEnd: (value) {
            setState(() => dragging = null);
            control('seek', value);
          },
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 18),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [Text(time(shownPosition)), Text(time(duration))],
          ),
        ),
        const SizedBox(height: 18),
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            IconButton(
              tooltip: '上一集',
              onPressed: () => control('previous'),
              icon: const Icon(Icons.skip_previous_rounded),
            ),
            const SizedBox(width: 10),
            IconButton.filled(
              tooltip: player['paused'] == true ? '继续播放' : '暂停',
              onPressed: () => control('toggle'),
              icon: Icon(
                player['paused'] == true
                    ? Icons.play_arrow_rounded
                    : Icons.pause_rounded,
              ),
              iconSize: 34,
            ),
            const SizedBox(width: 10),
            IconButton(
              tooltip: '下一集',
              onPressed: () => control('next'),
              icon: const Icon(Icons.skip_next_rounded),
            ),
          ],
        ),
        const SizedBox(height: 14),
        Row(
          children: [
            const Icon(Icons.volume_up_outlined),
            Expanded(
              child: Slider(
                max: 100,
                value: shownVolume,
                onChanged: (value) => setState(() => changingVolume = value),
                onChangeEnd: (value) {
                  setState(() => changingVolume = null);
                  control('volume', value);
                },
              ),
            ),
            Text(shownVolume.round().toString()),
          ],
        ),
      ],
    );
  }
}
