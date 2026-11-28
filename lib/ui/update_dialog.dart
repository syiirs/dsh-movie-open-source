import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:path/path.dart' as p;

import '../app_controller.dart';
import '../runtime/releases.dart';

class UpdateDialog extends StatefulWidget {
  const UpdateDialog(this.app, this.release, {super.key});
  final AppController app;
  final DesktopRelease release;
  @override
  State<UpdateDialog> createState() => _UpdateDialogState();
}

class _UpdateDialogState extends State<UpdateDialog> {
  bool downloading = false;
  double progress = 0;
  String? error;

  Future<void> _download() async {
    setState(() {
      downloading = true;
      error = null;
      progress = 0;
    });
    try {
      await widget.app.releases.install(
        widget.release,
        Directory(p.join(widget.app.data.path, 'updates')),
        (received, total) {
          if (mounted) setState(() => progress = received / total);
        },
      );
      if (mounted) Navigator.pop(context, true);
    } on Object catch (e) {
      if (mounted) {
        setState(() {
          downloading = false;
          error = e.toString();
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !downloading,
    child: AlertDialog(
      title: Text('有新版本 ${widget.release.version}'),
      content: SizedBox(
        width: 420,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (widget.release.notes.isNotEmpty)
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 180),
                child: SingleChildScrollView(child: Text(widget.release.notes)),
              ),
            if (downloading) ...[
              const SizedBox(height: 12),
              LinearProgressIndicator(value: progress),
              const SizedBox(height: 6),
              Text('${(progress * 100).round()}%'),
            ],
            if (error != null)
              Text(error!, style: const TextStyle(color: Colors.redAccent)),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: downloading ? null : () => Navigator.pop(context),
          child: const Text('稍后'),
        ),
        FilledButton(
          onPressed: downloading ? null : _download,
          child: Text(error == null ? '下载并安装' : '重试'),
        ),
      ],
    ),
  );
}
