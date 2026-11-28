import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;

import '../library/catalog.dart';

const appVersion = String.fromEnvironment('DSH_VERSION', defaultValue: '2.0.0');
const updateEndpoint = String.fromEnvironment(
  'DSH_UPDATE_MANIFEST',
  defaultValue: 'https://raw.githubusercontent.com/syiirs/dsh-movie-downloads/flutter-updates/updates.json',
);

typedef DownloadProgress = void Function(int received, int total);

class ReleaseAsset {
  ReleaseAsset.fromJson(Map<String, Object?> data)
    : url = Uri.parse(data['url'] as String),
      size = data['size'] as int,
      digest = data['sha256'] as String {
    if (url.scheme != 'https' ||
        !{
          'github.com',
          'raw.githubusercontent.com',
          'release-assets.githubusercontent.com',
        }.contains(url.host) ||
        url.userInfo.isNotEmpty ||
        url.hasFragment ||
        size <= 0 ||
        size > 3 * 1024 * 1024 * 1024 ||
        !RegExp(r'^[a-f0-9]{64}$').hasMatch(digest)) {
      throw const FormatException('发布文件的地址、大小或校验值无效');
    }
  }
  final Uri url;
  final int size;
  final String digest;
}

class DesktopRelease {
  const DesktopRelease(this.version, this.notes, this.asset);
  final String version;
  final String notes;
  final ReleaseAsset asset;
}

class Releases {
  Releases(this.publicKey);
  final String publicKey;

  Future<DesktopRelease?> check() async {
    final client = http.Client();
    try {
      final bytes = await fetchBytes(
        client,
        Uri.parse(updateEndpoint),
        48 * 1024,
      );
      final manifest = verifiedManifest(bytes, publicKey);
      final version = manifest['version'] as String;
      if (manifest['schema'] != 2 || manifest['platform'] != 'windows-x64') {
        throw const FormatException('发布清单与 Windows 客户端不兼容');
      }
      if (_compareVersions(version, appVersion) <= 0) return null;
      return DesktopRelease(
        version,
        manifest['notes']?.toString() ?? '',
        ReleaseAsset.fromJson(manifest['installer'] as Map<String, Object?>),
      );
    } finally {
      client.close();
    }
  }

  Future<void> install(
    DesktopRelease release,
    Directory directory,
    DownloadProgress onProgress,
  ) async {
    await directory.create(recursive: true);
    final file = File(
      '${directory.path}/DSH-Movie-${release.version}-Setup.exe',
    );
    await downloadVerified(release.asset, file, onProgress: onProgress);
    await Process.start(file.path, const [], mode: ProcessStartMode.detached);
  }
}

int _compareVersions(String a, String b) {
  List<int> parse(String text) {
    if (!RegExp(r'^\d{1,5}\.\d{1,5}\.\d{1,5}$').hasMatch(text)) {
      throw const FormatException('发布版本格式无效');
    }
    return text.split('.').map(int.parse).toList();
  }

  final lhs = parse(a);
  final rhs = parse(b);
  for (var i = 0; i < lhs.length; i++) {
    final cmp = lhs[i].compareTo(rhs[i]);
    if (cmp != 0) return cmp;
  }
  return 0;
}

Future<void> downloadVerified(
  ReleaseAsset asset,
  File destination, {
  DownloadProgress? onProgress,
}) async {
  final client = http.Client();
  final part = File('${destination.path}.part');
  try {
    final res = await client
        .send(http.Request('GET', asset.url))
        .timeout(const Duration(seconds: 30));
    final body = res.stream.timeout(const Duration(seconds: 45));
    if (res.statusCode != 200 ||
        (res.contentLength != null && res.contentLength != asset.size)) {
      await body.listen(null).cancel();
      throw HttpException('组件下载失败（HTTP ${res.statusCode}）');
    }
    final sink = part.openWrite();
    final digest = _Digest();
    final hashes = sha256.startChunkedConversion(digest);
    var received = 0;
    try {
      await for (final block in body) {
        received += block.length;
        if (received > asset.size) throw const FormatException('下载内容超过签名清单的大小');
        hashes.add(block);
        sink.add(block);
        await sink.flush();
        onProgress?.call(received, asset.size);
      }
    } finally {
      hashes.close();
      await sink.close();
    }
    if (received != asset.size || digest.value?.toString() != asset.digest) {
      throw const FormatException('下载未通过完整性校验');
    }
    await part.rename(destination.path);
  } finally {
    client.close();
    if (await part.exists()) await part.delete();
  }
}

class _Digest implements Sink<Digest> {
  Digest? value;

  // SHA-256 emits a single result.
  @override
  void add(Digest chunk) => value = chunk;
  @override
  void close() {}
}
