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
  const TransferDialog(this.app, this.title, {this.source = '', super.key});
  final AppController app;
  final MediaTitle title;
  final String source;
  @override
  State<TransferDialog> createState() => _TransferDialogState();
}

class _TransferDialogState extends State<TransferDialog> {
  late final url = TextEditingController(text: widget.source);
  final code = TextEditingController();
  TransferPreview? _preview;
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
        );
        if (mounted) {
          _preview = prepared;
          _selected.addAll(prepared.files);
        } else {
          prepared.close();
        }
      } else {
        final done = await widget.app.finishTransfer(
          previous,
          _selected.toList(),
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
                  '保存到 ${preview.input.provider.label} ${preview.directory}',
                ),
                SizedBox(
                  height: 215,
                  child: ListView(
                    children: [
                      for (final file in preview.files)
                        CheckboxListTile(
                          title: Text(file.name),
                          value: _selected.contains(file),
                          onChanged: _busy
                              ? null
                              : (checked) => setState(() {
                                  if (checked == true) {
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
