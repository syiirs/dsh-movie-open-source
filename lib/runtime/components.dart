import 'dart:io';
import 'dart:isolate';

import 'package:archive/archive_io.dart';
import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;

import '../library/catalog.dart';
import 'releases.dart';

const componentEndpoint = String.fromEnvironment(
  'DSH_COMPONENT_MANIFEST',
  defaultValue: 'https://raw.githubusercontent.com/syiirs/dsh-movie-downloads/flutter-updates/components.json',
);

class Components {
  Components(this.directory, this.publicKey);
  final Directory directory;
  final String publicKey;
  final _requests = <String, Future<String>>{};

  Future<String> executable(String name, {DownloadProgress? onProgress}) =>
      _requests.putIfAbsent(
        name,
        () => _install(
          name,
          onProgress,
        ).whenComplete(() => _requests.remove(name)),
      );

  Future<String> _install(String name, DownloadProgress? onProgress) async {
    if (!{'openlist', 'mpv', 'rife', 'ffprobe'}.contains(name)) {
      throw ArgumentError.value(name, 'name');
    }
    final override = Platform.environment['DSH_${name.toUpperCase()}_EXE'];
    if (override != null) {
      if (!await File(override).exists()) throw StateError('开发组件路径不存在');
      return override;
    }
    final local = p.join(directory.path, name);
    final entrypoint = name == 'rife'
        ? p.join('python312', 'python.exe')
        : '$name.exe';
    final marker = File(p.join(local, 'installed.txt'));
    if (await marker.exists()) {
      final revision = (await marker.readAsString()).trim();
      if (RegExp(r'^[a-f0-9]{64}$').hasMatch(revision)) {
        final entry = File(p.join(local, revision, entrypoint));
        if (await entry.exists()) return entry.path;
      }
    }
    final client = http.Client();
    late final Map<String, Object?> manifest;
    try {
      final bytes = await fetchBytes(
        client,
        Uri.parse(componentEndpoint),
        32 * 1024,
      );
      manifest = verifiedManifest(bytes, publicKey);
    } finally {
      client.close();
    }
    if (manifest['schema'] != 1 ||
        manifest['platform'] != 'windows-x64' ||
        manifest['components'] is! Map) {
      throw const FormatException('组件清单与 Windows 客户端不兼容');
    }
    final json = (manifest['components'] as Map)[name];
    if (json is! Map<String, Object?>) throw StateError('发布清单中缺少 $name 组件');
    final asset = ReleaseAsset.fromJson(json);
    final root = Directory(local);
    await root.create(recursive: true);
    final finalDir = Directory(p.join(local, asset.digest));
    final entry = File(p.join(finalDir.path, entrypoint));
    if (!await entry.exists()) {
      final workspace = await root.createTemp('download-');
      try {
        final zip = File(p.join(workspace.path, 'component.zip'));
        await downloadVerified(asset, zip, onProgress: onProgress);
        final extracted = Directory(p.join(workspace.path, 'extracted'));
        await extracted.create();
        final zipPath = zip.path;
        final target = extracted.path;
        await Isolate.run(() => _unpack(zipPath, target));
        if (!await File(p.join(extracted.path, entrypoint)).exists()) {
          throw const FormatException('组件包缺少程序入口');
        }
        await extracted.rename(finalDir.path);
      } finally {
        await workspace.delete(recursive: true);
      }
    }
    final next = File('${marker.path}.new');
    await next.writeAsString(asset.digest, flush: true);
    await next.rename(marker.path);
    return entry.path;
  }
}

void _unpack(String zip, String output) {
  final input = InputFileStream(zip);
  try {
    final archive = ZipDecoder().decodeStream(input, verify: true);
    final paths = <String>{};
    var size = 0;
    for (final item in archive.files) {
      final name = item.name
          .replaceAll(r'\', '/')
          .replaceFirst(RegExp(r'/+$'), '');
      final parts = name.split('/');
      if (item.isSymbolicLink ||
          parts.any(
            (entry) =>
                entry.isEmpty ||
                entry == '.' ||
                entry == '..' ||
                entry.endsWith('.') ||
                RegExp(r'[<>:"|?*\x00-\x1f]').hasMatch(entry),
          )) {
        throw const FormatException('组件文件路径无效');
      }
      if (!paths.add(name.toLowerCase()) ||
          (size += item.size) > 5 * 1024 * 1024 * 1024) {
        throw const FormatException('组件内容超过限制或包含重复路径');
      }
      final path = p.joinAll([output, ...parts]);
      if (!item.isFile) {
        Directory(path).createSync(recursive: true);
      } else {
        File(path).parent.createSync(recursive: true);
        final stream = OutputFileStream(path);
        try {
          item.writeContent(stream);
        } finally {
          stream.closeSync();
        }
      }
    }
  } finally {
    input.closeSync();
  }
}
