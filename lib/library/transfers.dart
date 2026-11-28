import 'dart:convert';

import 'package:crypto/crypto.dart';

import 'cloud.dart';
import 'database.dart';
import 'media.dart';
import 'share_gateway.dart';

class TransferPreview {
  TransferPreview({
    required this.title,
    required this.input,
    required this.directory,
    required this.gateway,
    required this.plan,
    required this.database,
    required this.api,
    required this.checkFiles,
  });

  final MediaTitle title;
  final ShareInput input;
  final String directory;
  final ShareGateway gateway;
  final SharePlan plan;
  final LibraryDatabase database;
  final OpenListApi api;
  final Future<void> Function() checkFiles;

  List<ShareEntry> get files => plan.files;

  Future<bool> commit(List<ShareEntry> chosen) async {
    if (chosen.isEmpty || chosen.any((entry) => !files.contains(entry))) {
      throw const FormatException('请选择要转存的条目');
    }
    final path = libraryPath(input.provider, directory);
    final identity = [
      input.provider.name,
      input.url.path,
      path,
      title.id,
      ...(chosen.map((entry) => entry.id).toList()..sort()),
    ];
    final key = 'transfer.${sha256.convert(utf8.encode(jsonEncode(identity)))}';
    final token = await api.token();
    final existing = await database.preference(key);
    if (existing == 'ready') return true;
    if (existing == null) {
      final before = await api.list(path, token, refresh: true);
      final names = before.map((item) => item['name']).toSet();
      if (chosen.any((entry) => names.contains(entry.name))) {
        throw const FormatException('目标目录已有同名条目，请先核对现有资源');
      }
      // If the client exits after submitting the remote operation, retry
      // checks the directory again instead of submitting a duplicate.
      await database.setPreference(key, 'submitted');
      await plan.submit(chosen);
    }
    final targets = chosen.map((entry) => '$path/${entry.name}').toSet();
    for (var attempt = 0; attempt < 6; attempt++) {
      final directoryContents = await api.list(path, token, refresh: true);
      final actualNames = directoryContents
          .map((entry) => '$path/${entry['name']}')
          .toSet();
      if (actualNames.containsAll(targets)) {
        await checkFiles();
        final seen = await database.cloudFiles(provider: input.provider);
        final videos = seen
            .where(
              (video) => targets.any(
                (target) =>
                    video.path == target || video.path.startsWith('$target/'),
              ),
            )
            .toList();
        if (videos.isNotEmpty &&
            targets.every(
              (target) => videos.any(
                (video) =>
                    video.path == target || video.path.startsWith('$target/'),
              ),
            )) {
          await database.bindCloudRecords(videos, title.id);
          await database.setPreference(key, 'ready');
          return true;
        }
      }
      if (attempt < 5) await Future<void>.delayed(const Duration(seconds: 2));
    }
    return false;
  }

  void close() => gateway.close();
}
