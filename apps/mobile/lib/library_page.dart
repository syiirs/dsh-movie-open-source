import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'client.dart';
import 'player_page.dart';

typedef RowData = Map<String, dynamic>;

class LibraryPage extends StatefulWidget {
  const LibraryPage({
    super.key,
    required this.client,
    required this.onRemotePlay,
  });
  final CompanionClient client;
  final VoidCallback onRemotePlay;
  @override
  State<LibraryPage> createState() => _LibraryPageState();
}

class _LibraryPageState extends State<LibraryPage> {
  final search = TextEditingController();
  String tab = 'net';
  List<RowData> entries = [];
  String? error;
  int generation = 0;
  int page = 0;
  int total = 0;
  bool loading = false;

  @override
  void initState() {
    super.initState();
    unawaited(load(reset: true));
  }

  Future<void> load({bool reset = false}) async {
    if (loading && !reset) return;
    final request = ++generation;
    final targetPage = reset ? 1 : page + 1;
    setState(() {
      loading = true;
      error = null;
      if (reset) {
        page = 0;
        entries = [];
        total = 0;
      }
    });
    final query = Uri(
      queryParameters: {'tab': tab, 'q': search.text, 'page': '$targetPage'},
    );
    try {
      final result = await widget.client.get('/library?${query.query}');
      if (!mounted || request != generation) return;
      setState(() {
        entries = [...entries, ...List<RowData>.from(result['items'] as List)];
        page = targetPage;
        total = result['total'] as int? ?? entries.length;
      });
    } catch (exception) {
      if (mounted && request == generation) {
        setState(() => error = exception.toString());
      }
    } finally {
      if (mounted && request == generation) setState(() => loading = false);
    }
  }

  Future<void> detail(RowData item) async {
    final remote = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => TitlePage(client: widget.client, item: item),
      ),
    );
    if (remote == true && mounted) widget.onRemotePlay();
  }

  @override
  void dispose() {
    search.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SearchBar(
                controller: search,
                hintText: '搜索片名',
                leading: IconButton(
                  icon: const Icon(Icons.search),
                  onPressed: () => load(reset: true),
                ),
                onSubmitted: (_) => load(reset: true),
              ),
              const SizedBox(height: 12),
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: 'net', label: Text('网盘片库')),
                  ButtonSegment(value: 'all', label: Text('全网目录')),
                ],
                selected: {tab},
                onSelectionChanged: (values) {
                  setState(() => tab = values.first);
                  load(reset: true);
                },
              ),
            ],
          ),
        ),
        if (loading) const LinearProgressIndicator(),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () => load(reset: true),
            child: ListView.builder(
              physics: const AlwaysScrollableScrollPhysics(),
              itemCount: entries.length + 1,
              itemBuilder: (context, index) {
                if (index == entries.length) {
                  return Padding(
                    padding: const EdgeInsets.all(16),
                    child: error != null
                        ? TextButton(
                            onPressed: () => load(reset: page == 0),
                            child: Text('$error · 重试'),
                          )
                        : entries.length < total
                        ? OutlinedButton(
                            onPressed: loading ? null : load,
                            child: const Text('加载更多'),
                          )
                        : entries.isEmpty && !loading
                        ? const Text('暂无影片')
                        : const SizedBox.shrink(),
                  );
                }
                final item = entries[index];
                final meta = [item['kind'], item['year']]
                    .where((value) => value != null && '$value'.isNotEmpty)
                    .join(' · ');
                return ListTile(
                  leading: const Icon(Icons.movie_outlined),
                  title: Text(
                    item['title'].toString(),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  subtitle: meta.isEmpty ? null : Text(meta),
                  trailing: item['score'] == null
                      ? null
                      : Text(item['score'].toString()),
                  onTap: () => detail(item),
                );
              },
            ),
          ),
        ),
      ],
    );
  }
}

class TitlePage extends StatefulWidget {
  const TitlePage({super.key, required this.client, required this.item});
  final CompanionClient client;
  final RowData item;
  @override
  State<TitlePage> createState() => _TitlePageState();
}

class _TitlePageState extends State<TitlePage> {
  late Future<RowData> request = getDetails();
  bool starting = false;

  Future<RowData> getDetails() =>
      widget.client.get('/title/${widget.item['id']}');

  Future<void> choose(RowData file) async {
    if (starting) return;
    final destination = await showModalBottomSheet<String>(
      context: context,
      builder: (sheet) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.tv_rounded),
              title: const Text('在电脑播放'),
              onTap: () => Navigator.pop(sheet, 'pc'),
            ),
            ListTile(
              leading: const Icon(Icons.smartphone_rounded),
              title: const Text('在手机播放'),
              onTap: () => Navigator.pop(sheet, 'phone'),
            ),
          ],
        ),
      ),
    );
    if (!mounted || destination == null) return;
    if (destination == 'phone') {
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => MobilePlayerPage(
            client: widget.client,
            id: file['id'].toString(),
            title: widget.item['title'].toString(),
          ),
        ),
      );
      return;
    }
    setState(() => starting = true);
    try {
      await widget.client.post('/player/play', {'id': file['id']});
      if (mounted) Navigator.of(context).pop(true);
    } catch (exception) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(exception.toString())));
      }
    } finally {
      if (mounted) setState(() => starting = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(widget.item['title'].toString())),
    body: FutureBuilder<RowData>(
      future: request,
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return Center(
            child: TextButton(
              onPressed: () => setState(() => request = getDetails()),
              child: Text('${snapshot.error} · 重试'),
            ),
          );
        }
        final item = snapshot.data;
        if (item == null) {
          return const Center(child: CircularProgressIndicator());
        }
        final episodes = List<RowData>.from(item['episodes'] as List);
        final summary = item['overview']?.toString() ?? '';
        return ListView(
          padding: const EdgeInsets.all(18),
          children: [
            if (summary.isNotEmpty) ...[
              Text(summary),
              const SizedBox(height: 18),
            ],
            if (starting) const LinearProgressIndicator(),
            if (episodes.isEmpty) const Text('暂无可播放的网盘文件'),
            for (final episode in episodes)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.play_circle_outline),
                title: Text(episode['title'].toString()),
                subtitle: (episode['episode'] as int) > 0
                    ? Text('第 ${episode['episode']} 集')
                    : null,
                onTap: starting ? null : () => choose(episode),
              ),
          ],
        );
      },
    ),
  );
}
