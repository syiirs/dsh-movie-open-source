import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../app_controller.dart';
import '../library/cloud.dart';
import '../library/pansou.dart';
import '../runtime/releases.dart';
import 'config_dialog.dart';
import 'gallery.dart';

void showMessage(BuildContext context, Object message) {
  ScaffoldMessenger.of(context)
      .showSnackBar(SnackBar(content: Text('$message')));
}

class SettingsPage extends StatelessWidget {
  const SettingsPage(this.app, {required this.onCheckUpdates, super.key});
  final AppController app;
  final VoidCallback onCheckUpdates;

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.fromLTRB(28, 68, 28, 28),
    children: [
      const Text(
        '设置',
        style: TextStyle(fontSize: 28, fontWeight: FontWeight.w700),
      ),
      const SizedBox(height: 22),
      const Text(
        '网盘与片库',
        style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
      ),
      const SizedBox(height: 10),
      for (final provider in CloudProvider.values)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(10),
            ),
            tileColor: panel,
            leading: const Icon(Icons.cloud_outlined),
            title: Text(provider.label),
            subtitle: Text(
              app.errors[provider] ??
                  (app.folders.containsKey(provider)
                      ? '影片目录  ${app.folders[provider]}'
                      : '未配置'),
            ),
            trailing: TextButton(
              onPressed: () => showDialog<void>(
                context: context,
                builder: (_) => _CloudEditor(app, provider),
              ),
              child: Text(app.folders.containsKey(provider) ? '编辑' : '连接'),
            ),
          ),
        ),
      const SizedBox(height: 22),
      const Text(
        '播放',
        style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
      ),
      const SizedBox(height: 10),
      for (final entry in const {
        'resume': '从上次位置继续播放',
        'subtitles': '加载同名字幕',
        'danmaku': '加载同名弹幕',
        'rife': '默认启用补帧',
      }.entries)
        SwitchListTile(
          title: Text(entry.value),
          value: app.playback[entry.key]!,
          onChanged: (value) => app.setPlayback(entry.key, value),
        ),
      const SizedBox(height: 22),
      const Text(
        '影视资料与搜源',
        style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
      ),
      const SizedBox(height: 10),
      ListTile(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        tileColor: panel,
        leading: const Icon(Icons.movie_filter_outlined),
        title: const Text('TMDB'),
        subtitle: Text(app.tmdbConfigured ? '已配置' : '未配置'),
        trailing: TextButton(
          onPressed: () => _tmdbSettings(context),
          child: const Text('编辑'),
        ),
      ),
      const SizedBox(height: 10),
      ListTile(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        tileColor: panel,
        leading: const Icon(Icons.manage_search),
        title: const Text('PanSou 服务'),
        subtitle: const Text('连接你已有的搜索服务'),
        trailing: TextButton(
          onPressed: () => _sourceSettings(context),
          child: const Text('编辑'),
        ),
      ),
      const SizedBox(height: 22),
      const Text(
        '配置与更新',
        style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
      ),
      Wrap(
        spacing: 8,
        children: [
          OutlinedButton(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (_) => ConfigDialog(app, importing: true),
            ),
            child: const Text('导入配置'),
          ),
          OutlinedButton(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (_) => ConfigDialog(app, importing: false),
            ),
            child: const Text('导出配置'),
          ),
        ],
      ),
      const SizedBox(height: 10),
      ListTile(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        tileColor: panel,
        leading: const Icon(Icons.system_update_alt),
        title: const Text('当前版本 $appVersion'),
        trailing: TextButton(
          onPressed: onCheckUpdates,
          child: const Text('检查更新'),
        ),
      ),
    ],
  );

  Future<void> _sourceSettings(BuildContext context) async {
    final value = await app.database.preference('pansou.url');
    if (!context.mounted) return;
    final url = TextEditingController(text: value);
    final token = TextEditingController();
    await showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('PanSou 服务'),
        content: SizedBox(
          width: 440,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: url,
                decoration: const InputDecoration(
                  labelText: '服务地址',
                  hintText: 'https://pansou.example/',
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: token,
                obscureText: true,
                decoration: const InputDecoration(labelText: '访问令牌（服务开启鉴权时）'),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () async {
              final uri = Uri.tryParse(url.text.trim());
              if (uri == null ||
                  !{'http', 'https'}.contains(uri.scheme) ||
                  uri.host.isEmpty ||
                  uri.userInfo.isNotEmpty ||
                  uri.hasQuery ||
                  uri.hasFragment) {
                showMessage(context, '请输入有效的 PanSou 服务地址');
                return;
              }
              final normalized = uri.path.endsWith('/')
                  ? uri
                  : uri.replace(path: '${uri.path}/');
              if (token.text.trim().contains(RegExp(r'\s'))) {
                showMessage(context, '访问令牌不能包含空白字符');
                return;
              }
              try {
                await PanSou(normalized).test();
              } on Object catch (error) {
                if (context.mounted) showMessage(context, error);
                return;
              }
              await app.database.setPreference(
                'pansou.url',
                normalized.toString(),
              );
              if (token.text.trim().isNotEmpty) {
                await app.secrets.write(
                  key: 'pansou_token',
                  value: token.text.trim(),
                );
              }
              if (context.mounted) Navigator.pop(context);
            },
            child: const Text('保存并测试'),
          ),
        ],
      ),
    );
    url.dispose();
    token.dispose();
  }

  Future<void> _tmdbSettings(BuildContext context) async {
    final input = TextEditingController();
    var busy = false;
    String? error;
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (context) => StatefulBuilder(
        builder: (context, update) => AlertDialog(
          title: const Text('TMDB API'),
          content: SizedBox(
            width: 460,
            child: TextField(
              controller: input,
              enabled: !busy,
              obscureText: true,
              decoration: InputDecoration(
                labelText: 'API 密钥或读取令牌',
                errorText: error,
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: busy ? null : () => Navigator.pop(context),
              child: const Text('取消'),
            ),
            FilledButton(
              onPressed: busy
                  ? null
                  : () async {
                      update(() {
                        busy = true;
                        error = null;
                      });
                      try {
                        await app.setTmdb(input.text);
                        if (context.mounted) Navigator.pop(context);
                      } on Object catch (e) {
                        if (context.mounted) {
                          update(() {
                            busy = false;
                            error = e.toString();
                          });
                        }
                      }
                    },
              child: Text(busy ? '测试中' : '保存并验证'),
            ),
          ],
        ),
      ),
    );
    input.dispose();
  }
}

class _CloudEditor extends StatefulWidget {
  const _CloudEditor(this.app, this.provider);
  final AppController app;
  final CloudProvider provider;
  @override
  State<_CloudEditor> createState() => _CloudEditorState();
}

class _CloudEditorState extends State<_CloudEditor> {
  final folder = TextEditingController();
  final token = TextEditingController();
  final clientId = TextEditingController();
  final secret = TextEditingController();
  final transferCookie = TextEditingController();
  bool online = true;
  bool loading = false;
  bool saving = false;
  String? error;
  bool get baidu => widget.provider == CloudProvider.baidu;

  @override
  void initState() {
    super.initState();
    folder.text = widget.app.folders[widget.provider] ?? '';
    if (widget.app.folders.containsKey(widget.provider)) _read();
    if (folder.text.isEmpty) _readImportedDirectory();
  }

  Future<void> _readImportedDirectory() async {
    final value = await widget.app.database.preference(
      'directoryHint.${widget.provider.name}',
    );
    if (mounted && folder.text.isEmpty && value != null) folder.text = value;
  }

  Future<void> _read() async {
    setState(() => loading = true);
    try {
      final current = await widget.app.cloudSettings(widget.provider);
      if (!mounted) return;
      clientId.text = current['client_id']?.toString() ?? '';
      online = current['use_online_api'] != false;
    } on Object catch (e) {
      if (mounted) error = e.toString();
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _save() async {
    setState(() {
      saving = true;
      error = null;
    });
    try {
      await widget.app.saveCloud(widget.provider, folder.text.trim(), {
        if (baidu) 'use_online_api': online,
        if (baidu && clientId.text.trim().isNotEmpty)
          'client_id': clientId.text.trim(),
        if (baidu && secret.text.trim().isNotEmpty)
          'client_secret': secret.text.trim(),
        if (token.text.trim().isNotEmpty)
          (baidu ? 'refresh_token' : 'cookie'): token.text.trim(),
      });
      if (baidu && transferCookie.text.trim().isNotEmpty) {
        await widget.app.secrets.write(
          key: 'baidu_share_cookie',
          value: transferCookie.text.trim(),
        );
      }
      if (mounted) Navigator.pop(context);
    } on Object catch (e) {
      if (mounted) {
        setState(() {
          saving = false;
          error = e.toString();
        });
      }
    }
  }

  @override
  void dispose() {
    folder.dispose();
    token.dispose();
    clientId.dispose();
    secret.dispose();
    transferCookie.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(widget.provider.label),
    content: SizedBox(
      width: 440,
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (loading || saving) const LinearProgressIndicator(),
            TextField(
              controller: folder,
              enabled: !saving && !loading,
              decoration: const InputDecoration(
                labelText: '影片目录',
                hintText: '例如 /影视',
              ),
            ),
            TextField(
              controller: token,
              obscureText: true,
              enabled: !saving && !loading,
              decoration: InputDecoration(
                labelText: baidu ? '刷新令牌' : '夸克 Cookie',
                helperText: '留空沿用已保存授权',
              ),
            ),
            if (baidu) ...[
              CheckboxListTile(
                value: online,
                onChanged: saving || loading
                    ? null
                    : (value) => setState(() => online = value ?? true),
                title: const Text('使用 OpenList 在线刷新接口'),
              ),
              if (!online) ...[
                TextField(
                  controller: clientId,
                  enabled: !saving && !loading,
                  decoration: const InputDecoration(
                    labelText: 'OAuth Client ID',
                  ),
                ),
                TextField(
                  controller: secret,
                  obscureText: true,
                  enabled: !saving && !loading,
                  decoration: const InputDecoration(
                    labelText: 'OAuth Client Secret',
                  ),
                ),
              ],
              TextField(
                controller: transferCookie,
                obscureText: true,
                enabled: !saving && !loading,
                decoration: const InputDecoration(
                  labelText: '百度转存 Cookie',
                  helperText: '使用分享链接转存时填写',
                ),
              ),
            ],
            TextButton(
              onPressed: () async {
                await Clipboard.setData(
                  ClipboardData(
                    text:
                        'https://doc.oplist.org/guide/drivers/${baidu ? 'baidu' : 'quark'}',
                  ),
                );
                if (context.mounted) showMessage(context, '获取授权说明链接已复制');
              },
              child: const Text('复制授权说明链接'),
            ),
            if (error != null)
              Text(error!, style: const TextStyle(color: Colors.redAccent)),
          ],
        ),
      ),
    ),
    actions: [
      TextButton(
        onPressed: saving ? null : () => Navigator.pop(context),
        child: const Text('取消'),
      ),
      FilledButton(
        onPressed: saving || loading ? null : _save,
        child: const Text('保存并验证'),
      ),
    ],
  );
}
