import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../library/media.dart';

const canvas = Color(0xff0f1118);
const panel = Color(0xff181b25);
const muted = Color(0xffa7adc1);
const accent = Color(0xffb2a1ff);

class FilmImage extends StatelessWidget {
  const FilmImage(this.url, {this.width = 360, super.key});
  final Uri? url;
  final int width;

  @override
  Widget build(BuildContext context) {
    const placeholder = ColoredBox(
      color: Color(0xff242738),
      child: Center(
        child: Icon(Icons.movie_outlined, color: Color(0xff686c85)),
      ),
    );
    final original = url;
    if (original == null) return placeholder;
    final segments = original.pathSegments;
    final expanded =
        width >= 1000 &&
            original.host == 'image.tmdb.org' &&
            segments.length == 4 &&
            segments[0] == 't' &&
            segments[1] == 'p' &&
            RegExp(r'^w\d+$').hasMatch(segments[2])
        ? original.replace(pathSegments: ['t', 'p', 'w780', segments[3]])
        : original;
    return Image.network(
      expanded.toString(),
      fit: BoxFit.cover,
      cacheWidth: width,
      errorBuilder: (_, _, _) => expanded == original
          ? placeholder
          : Image.network(
              original.toString(),
              cacheWidth: width,
              fit: BoxFit.cover,
              errorBuilder: (_, _, _) => placeholder,
            ),
      frameBuilder: (_, child, frame, synchronous) =>
          synchronous || frame != null ? child : placeholder,
    );
  }
}

class Spotlight extends StatefulWidget {
  const Spotlight({required this.items, required this.onOpen, super.key});
  final List<MediaTitle> items;
  final ValueChanged<MediaTitle> onOpen;

  @override
  State<Spotlight> createState() => _SpotlightState();
}

class _SpotlightState extends State<Spotlight> {
  int selected = 0;
  Timer? timer;
  bool hovered = false;
  bool focused = false;

  @override
  void initState() {
    super.initState();
    timer = Timer.periodic(const Duration(seconds: 9), (_) {
      if (!mounted || hovered || focused || widget.items.length < 2) return;
      final render = context.findRenderObject();
      if (render is! RenderBox ||
          !render.attached ||
          render.localToGlobal(Offset(0, render.size.height)).dy < 0) {
        return;
      }
      setState(() => selected = (selected + 1) % widget.items.length);
    });
  }

  @override
  void didUpdateWidget(Spotlight oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.items.firstOrNull?.id != widget.items.firstOrNull?.id ||
        selected >= widget.items.length) {
      selected = 0;
    }
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final current = widget.items[selected];
    return MouseRegion(
      onEnter: (_) => hovered = true,
      onExit: (_) => hovered = false,
      child: Focus(
        onFocusChange: (value) => focused = value,
        child: SizedBox(
          height: (MediaQuery.sizeOf(context).height * .58).clamp(300.0, 530.0),
          child: Stack(
            fit: StackFit.expand,
            children: [
              FilmImage(
                current.backdrop ?? current.cover,
                width: 1280,
                key: ValueKey(current.id),
              ),
              const DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      Color(0x550f1118),
                      Color(0x0a0f1118),
                      Color(0xf50f1118),
                      canvas,
                    ],
                    stops: [0, .25, .82, 1],
                  ),
                ),
              ),
              Positioned(
                left: 28,
                right: 28,
                bottom: 12,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      current.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 32,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      [
                        if (current.year case final year?) '$year',
                        current.kind.label,
                      ].join(' · '),
                      style: const TextStyle(color: muted),
                    ),
                    if (current.overview.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 6, bottom: 10),
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 580),
                          child: Text(
                            current.overview,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ),
                    FilledButton.tonal(
                      onPressed: () => widget.onOpen(current),
                      child: const Text('详情'),
                    ),
                    const SizedBox(height: 12),
                    SizedBox(
                      height: 58,
                      child: ListView.separated(
                        scrollDirection: Axis.horizontal,
                        itemCount: widget.items.length,
                        separatorBuilder: (_, _) => const SizedBox(width: 8),
                        itemBuilder: (context, index) {
                          final entry = widget.items[index];
                          return Tooltip(
                            message: entry.title,
                            child: OutlinedButton(
                              onPressed: () => setState(() => selected = index),
                              style: OutlinedButton.styleFrom(
                                side: BorderSide(
                                  width: 2,
                                  color: selected == index
                                      ? accent
                                      : Colors.transparent,
                                ),
                                padding: const EdgeInsets.all(2),
                                shape: RoundedRectangleBorder(
                                  borderRadius: BorderRadius.circular(8),
                                ),
                              ),
                              child: SizedBox(
                                width: 96,
                                height: 54,
                                child: ClipRRect(
                                  borderRadius: BorderRadius.circular(5),
                                  child: FilmImage(
                                    entry.backdrop ?? entry.cover,
                                    width: 180,
                                  ),
                                ),
                              ),
                            ),
                          );
                        },
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class FilmCard extends StatelessWidget {
  const FilmCard(this.item, {required this.onTap, this.extra, super.key});
  final MediaTitle item;
  final VoidCallback onTap;
  final String? extra;

  @override
  Widget build(BuildContext context) {
    final score = item.primaryRating?.label ?? '暂无评分';
    return Material(
      color: panel,
      borderRadius: BorderRadius.circular(12),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: Stack(
                fit: StackFit.expand,
                children: [
                  FilmImage(item.cover ?? item.backdrop),
                  Positioned(
                    left: 8,
                    top: 8,
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        color: Colors.black87,
                        borderRadius: BorderRadius.circular(7),
                      ),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                        child: Text(
                          score,
                          style: TextStyle(
                            fontSize: 11,
                            color: item.primaryRating == null
                                ? muted
                                : const Color(0xffffd170),
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 9, 10, 10),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    item.title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    [
                      item.kind.label,
                      if (item.year case final year?) '$year',
                      ?extra,
                    ].join(' · '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(color: muted, fontSize: 11),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class RatingTile extends StatelessWidget {
  const RatingTile(this.rating, {super.key});
  final MediaRating? rating;

  @override
  Widget build(BuildContext context) => Container(
    width: 118,
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: panel,
      borderRadius: BorderRadius.circular(12),
      border: Border.all(color: const Color(0xff303444)),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          rating?.label ?? '—',
          style: const TextStyle(fontSize: 24, color: Color(0xffffd170)),
        ),
        Text(
          rating == null ? '暂无评分' : rating?.source?.label ?? '来源未记录',
          style: const TextStyle(color: muted, fontSize: 12),
        ),
      ],
    ),
  );
}
