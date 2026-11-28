import 'dart:io';

import 'package:file_selector/file_selector.dart';
import 'package:material_ui/material_ui.dart';

import '../app_controller.dart';
import '../runtime/config_archive.dart';
import 'settings.dart';

class ConfigDialog extends StatefulWidget {
  const ConfigDialog(this.app, {required this.importing, super.key});
  final AppController app;
  final bool importing;
  @override
  State<ConfigDialog> createState() => _ConfigDialogState();
}

class _ConfigDialogState extends State<ConfigDialog> {
  final password = TextEditingController();
  bool confidential = false;
  bool working = false;
  String? error;

  Future<void> _execute() async {
    if (!widget.importing && confidential && password.text.length < 8) {
      setState(() => error = '请使用至少 8 位的导出密码');
      return;
    }
    setState(() {
      working = true;
      error = null;
    });
    try {
      if (widget.importing) {
        final file = await openFile(
          acceptedTypeGroups: const [
            XTypeGroup(label: 'DSH 配置', extensions: ['json']),
          ],
        );
        if (file == null) return;
        if (await file.length() > 512 * 1024) {
          throw const FormatException('配置文件过大');
        }
        final config = await decodeConfig(
          await file.readAsString(),
          password: password.text,
        );
        final errors = await widget.app.importSettings(
          config.settings,
          hasAuthorization: config.encrypted,
        );
        if (mounted && errors.isNotEmpty) {
          setState(() => error = errors.join('\n'));
          return;
        }
      } else {
        final location = await getSaveLocation(suggestedName: 'DSH-配置.json');
        if (location == null) return;
        final config = await widget.app.exportSettings(
          includeAuthorization: confidential,
        );
        final text = await encodeConfig(
          config,
          password: confidential ? password.text : null,
        );
        await File(location.path).writeAsString(text, flush: true);
      }
      if (mounted) {
        showMessage(context, widget.importing ? '配置已导入' : '配置已导出');
        Navigator.pop(context);
      }
    } on Object catch (e) {
      if (mounted) setState(() => error = e.toString());
    } finally {
      if (mounted) setState(() => working = false);
    }
  }

  @override
  void dispose() {
    password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !working,
    child: AlertDialog(
      title: Text(widget.importing ? '导入配置' : '导出配置'),
      content: SizedBox(
        width: 435,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (working) const LinearProgressIndicator(),
            if (widget.importing)
              const Text('选择配置文件。包含网盘授权时，会逐家测试连接并更新挂载。')
            else
              SwitchListTile(
                title: const Text('同时导出网盘授权'),
                subtitle: const Text('授权参数用你的密码加密'),
                value: confidential,
                onChanged: working
                    ? null
                    : (value) => setState(() => confidential = value),
              ),
            if (widget.importing || confidential)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: TextField(
                  controller: password,
                  obscureText: true,
                  enabled: !working,
                  decoration: InputDecoration(
                    labelText: widget.importing ? '导出密码（加密文件）' : '导出密码',
                  ),
                ),
              ),
            if (error != null)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(
                  error!,
                  style: const TextStyle(color: Colors.redAccent),
                ),
              ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: working ? null : () => Navigator.pop(context),
          child: const Text('取消'),
        ),
        FilledButton(
          onPressed: working ? null : _execute,
          child: Text(widget.importing ? '选择配置文件并导入' : '选择保存位置'),
        ),
      ],
    ),
  );
}
