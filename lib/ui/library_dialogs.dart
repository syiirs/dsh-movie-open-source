import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../app_controller.dart';
import '../library/cloud.dart';
import '../library/media.dart';
import '../library/share_gateway.dart';
import '../library/transfers.dart';
import 'gallery.dart';

class MatchDialog extends StatefulWidget {
  const MatchDialog(this.app, this.files, {super.key});
  final AppController app;
  final List<CloudFile> files;

  @override
  State<MatchDialog> createState() => _MatchDialogState();
}

class _MatchDialogState extends State<MatchDialog> {
  Timer? _delay;
  Future<List<MediaTitle>>? _results;
  final query = TextEditingController();
  bool probing = false;
  String? probeError;

  @override
  void dispose() {
    _delay?.cancel();
    query.dispose();
    super.dispose();
  }

  Future<void> _probe() async {
    final file = widget.files.firstOrNull;
    if (file == null) return;
    setState(() {
      probing = true;
      probeError = null;
    });
    try {
      final result = await widget.app.probeFileTitle(file);
      if (!mounted) return;
      if (result == null) {
        probeError = '该视频没有可读的内嵌标题';
      } else {
        query.text = result;
        _find(result);
      }
    } on Object catch (error) {
      if (mounted) probeError = error.toString();
    } finally {
      if (mounted) setState(() => probing = false);
    }
  }

  void _find(String value) {
    _delay?.cancel();
    _delay = Timer(const Duration(milliseconds: 180), () {
      if (!mounted) return;
      setState(
        () => _results = value.trim().isEmpty
            ? null
            : widget.app.database.catalog(search: value, limit: 30),
      );
    });
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('匹配影片'),
    content: SizedBox(
      width: 495,
      height: 340,
      child: Column(
        children: [
          TextField(
            autofocus: true,
            controller: query,
            onChanged: _find,
            decoration: const InputDecoration(hintText: '输入正式片名'),
          ),
          Align(
            alignment: Alignment.centerRight,
            child: TextButton(
              onPressed: probing ? null : _probe,
              child: Text(probing ? '读取中' : '读取视频内嵌标题'),
            ),
          ),
          if (probeError != null)
            Text(probeError!, style: const TextStyle(color: Colors.redAccent)),
          const SizedBox(height: 8),
          Expanded(
            child: FutureBuilder<List<MediaTitle>>(
              future: _results,
              builder: (context, snapshot) {
                if (_results == null) {
                  return const Center(child: Text('搜索后选择正确的作品'));
                }
                if (snapshot.hasError) return Text('${snapshot.error}');
                final matches = snapshot.data;
                if (matches == null) {
                  return const Center(child: CircularProgressIndicator());
                }
                if (matches.isEmpty) {
                  return const Center(child: Text('没有匹配的目录条目'));
                }
                return ListView.builder(
                  itemCount: matches.length,
                  itemBuilder: (_, index) {
                    final item = matches[index];
                    return ListTile(
                      leading: SizedBox(
                        width: 34,
                        child: FilmImage(item.cover, width: 65),
                      ),
                      title: Text(item.title),
                      subtitle: Text(
                        [
                          item.kind.label,
                          if (item.year case final year?) '$year',
                        ].join(' · '),
                      ),
                      onTap: () async {
                        await widget.app.bind(widget.files, item);
                        if (context.mounted) Navigator.pop(context, item);
                      },
                    );
                  },
                );
              },
            ),
          ),
        ],
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('取消'),
      ),
    ],
  );
}

class TransferDialog extends StatefulWidget {
  const TransferDialog(
    this.app,
    this.title, {
    this.source = '',
    this.missing,
    super.key,
  });
  final AppController app;
  final MediaTitle title;
  final String source;
  final MissingEpisodes? missing;
  @override
  State<TransferDialog> createState() => _TransferDialogState();
}

class _TransferDialogState extends State<TransferDialog> {
  late final url = TextEditingController(text: widget.source);
  final code = TextEditingController();
  TransferPreview? _preview;
  final _folders = <(SharePlan, String)>[];
  final _selected = <ShareEntry>{};
  bool _busy = false;
  String? _status;

  Future<void> _next() async {
    setState(() {
      _busy = true;
      _status = null;
    });
    try {
      final previous = _preview;
      if (previous == null) {
        final prepared = await widget.app.prepareTransfer(
          widget.title,
          url.text,
          code.text,
          missing: widget.missing,
        );
        if (mounted) {
          _preview = prepared;
          _folders.add((prepared.plan, '分享根目录'));
          _selectCandidates();
        } else {
          prepared.close();
        }
      } else {
        final done = await widget.app.finishTransfer(
          previous,
          _selected.toList(),
          source: _folders.last.$1,
        );
        if (!mounted) return;
        if (done) {
          Navigator.pop(context, true);
          return;
        }
        _status = '等待网盘同步。可以再次核对目录，客户端会先检查上次任务。';
      }
    } on Object catch (error) {
      if (mounted) _status = error.toString();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _selectCandidates() {
    final gap = widget.missing;
    final entries = _folders.last.$1.files;
    if (gap == null) {
      _selected
        ..clear()
        ..addAll(entries);
      return;
    }
    final perEpisode = <int, ShareEntry>{};
    for (final entry in entries) {
      if (gap.match(entry) case final episode?) {
        perEpisode.putIfAbsent(episode, () => entry);
      }
    }
    _selected
      ..clear()
      ..addAll(perEpisode.values);
  }

  Future<void> _openFolder(ShareEntry folder) async {
    final open = _folders.last.$1.open;
    if (open == null) return;
    setState(() {
      _busy = true;
      _status = null;
    });
    try {
      final next = await open(folder);
      if (mounted) {
        _folders.add((next, folder.name));
        _selectCandidates();
      }
    } on Object catch (error) {
      if (mounted) _status = error.toString();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  void dispose() {
    _preview?.close();
    url.dispose();
    code.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final preview = _preview;
    final gap = widget.missing;
    final entries = preview == null
        ? const <ShareEntry>[]
        : preview.candidates(_folders.last.$1);
    return PopScope(
      canPop: !_busy,
      child: AlertDialog(
        title: Text('${widget.title.title} · 转存'),
        content: SizedBox(
          width: 490,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (_busy) const LinearProgressIndicator(),
              if (_status != null)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 12),
                  child: Text(_status!),
                ),
              if (preview == null) ...[
                TextField(
                  controller: url,
                  enabled: !_busy,
                  decoration: const InputDecoration(labelText: '百度或夸克分享链接'),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: code,
                  enabled: !_busy,
                  decoration: const InputDecoration(labelText: '提取码（可选）'),
                ),
              ] else ...[
                Text(
                  '保存到 ${preview.input.provider.label} ${preview.destination}',
                ),
                if (gap != null) ...[
                  Text('第 ${gap.season} 季 · 已选 ${_selected.length} 集'),
                  if (_folders.length > 1)
                    TextButton.icon(
                      onPressed: _busy
                          ? null
                          : () => setState(() {
                              _folders.removeLast();
                              _status = null;
                              _selectCandidates();
                            }),
                      icon: const Icon(Icons.arrow_back),
                      label: Text(_folders.last.$2),
                    ),
                ],
                SizedBox(
                  height: 215,
                  child: entries.isEmpty
                      ? const Center(child: Text('此目录没有能确认集号的缺集，请换一个分享链接。'))
                      : ListView(
                          children: [
                            for (final file in entries)
                              if (gap != null && file.directory)
                                ListTile(
                                  leading: const Icon(Icons.folder_outlined),
                                  title: Text(file.name),
                                  onTap: _busy ? null : () => _openFolder(file),
                                )
                              else
                                CheckboxListTile(
                                  title: Text(file.name),
                                  subtitle: gap == null
                                      ? null
                                      : Text('第 ${gap.match(file)} 集'),
                                  value: _selected.contains(file),
                                  onChanged: _busy
                                      ? null
                                      : (checked) => setState(() {
                                          if (checked == true) {
                                            if (gap != null) {
                                              _selected.removeWhere(
                                                (entry) =>
                                                    gap.match(entry) ==
                                                    gap.match(file),
                                              );
                                            }
                                            _selected.add(file);
                                          } else {
                                            _selected.remove(file);
                                          }
                                        }),
                                ),
                          ],
                        ),
                ),
              ],
            ],
          ),
        ),
        actions: [
          if (preview != null)
            TextButton(
              onPressed: _busy
                  ? null
                  : () => setState(() {
                      preview.close();
                      _preview = null;
                      _folders.clear();
                      _selected.clear();
                      _status = null;
                    }),
              child: const Text('更换链接'),
            ),
          TextButton(
            onPressed: _busy ? null : () => Navigator.pop(context),
            child: const Text('关闭'),
          ),
          FilledButton(
            onPressed: _busy || (preview != null && _selected.isEmpty)
                ? null
                : _next,
            child: Text(preview == null ? '预览' : '确认转存'),
          ),
        ],
      ),
    );
  }
}
