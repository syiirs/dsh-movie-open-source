import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:media_kit/media_kit.dart';
import 'package:media_kit_video/media_kit_video.dart';

import 'client.dart';

class MobilePlayerPage extends StatefulWidget {
  const MobilePlayerPage({
    super.key,
    required this.client,
    required this.id,
    required this.title,
  });
  final CompanionClient client;
  final String id;
  final String title;
  @override
  State<MobilePlayerPage> createState() => _MobilePlayerPageState();
}

class _MobilePlayerPageState extends State<MobilePlayerPage> {
  final Player player = Player();
  late final VideoController controller = VideoController(player);
  late final StreamSubscription<String> errors;
  List<({double seconds, String text})> comments = [];
  bool visible = true;
  String? playbackError;

  @override
  void initState() {
    super.initState();
    errors = player.stream.error.listen((error) {
      if (mounted) setState(() => playbackError = '视频暂时无法播放');
    });
    unawaited(start());
    unawaited(loadComments());
  }

  Future<void> start() async {
    try {
      await player.open(
        Media(
          widget.client.location('/stream/${widget.id}').toString(),
          httpHeaders: widget.client.headers,
        ),
      );
    } catch (_) {
      if (mounted) setState(() => playbackError = '视频暂时无法播放');
    }
  }

  Future<void> loadComments() async {
    try {
      final result = await widget.client.get('/comments/${widget.id}');
      final rows = List<Map<String, dynamic>>.from(result['items'] as List);
      if (mounted) {
        setState(() {
          comments = rows
              .map(
                (row) => (
                  seconds: (row['seconds'] as num).toDouble(),
                  text: row['text'] as String,
                ),
              )
              .toList();
        });
      }
    } catch (_) {
      /* Video can play while its optional comments are unavailable. */
    }
  }

  @override
  void dispose() {
    unawaited(errors.cancel());
    unawaited(player.dispose());
    super.dispose();
  }

  Widget drawComments(BoxConstraints screen, Duration? position) {
    final seconds = (position?.inMilliseconds ?? 0) / 1000;
    var start = 0;
    var end = comments.length;
    while (start < end) {
      final middle = (start + end) ~/ 2;
      if (comments[middle].seconds < seconds - 6) {
        start = middle + 1;
      } else {
        end = middle;
      }
    }
    final lanes = (screen.maxHeight / 45).floor().clamp(1, 8);
    return ClipRect(
      child: Stack(
        children: [
          for (
            int i = start;
            i < comments.length &&
                i < start + 24 &&
                comments[i].seconds <= seconds;
            i++
          )
            Positioned(
              left:
                  screen.maxWidth -
                  (screen.maxWidth + 180) *
                      ((seconds - comments[i].seconds) / 6),
              top: 12 + 29.0 * (i % lanes),
              child: Text(
                comments[i].text,
                maxLines: 1,
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 14,
                  shadows: [Shadow(color: Colors.black, blurRadius: 5)],
                ),
              ),
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: Colors.black,
    appBar: AppBar(
      title: Text(widget.title),
      actions: [
        IconButton(
          tooltip: visible ? '关闭弹幕' : '开启弹幕',
          onPressed: () => setState(() => visible = !visible),
          icon: Icon(
            visible ? Icons.subtitles_outlined : Icons.subtitles_off_outlined,
          ),
        ),
      ],
    ),
    body: playbackError != null
        ? Center(child: Text(playbackError!))
        : Center(
            child: AspectRatio(
              aspectRatio: 16 / 9,
              child: Video(
                controller: controller,
                controls: (video) => Stack(
                  fit: StackFit.expand,
                  children: [
                    IgnorePointer(
                      child: LayoutBuilder(
                        builder: (context, constraints) =>
                            StreamBuilder<Duration>(
                              stream: player.stream.position,
                              builder: (context, snapshot) =>
                                  visible && comments.isNotEmpty
                                  ? drawComments(constraints, snapshot.data)
                                  : const SizedBox.shrink(),
                            ),
                      ),
                    ),
                    AdaptiveVideoControls(video),
                  ],
                ),
              ),
            ),
          ),
  );
}
