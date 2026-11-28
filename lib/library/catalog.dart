import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';

import 'package:basic_utils/basic_utils.dart';
import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:unorm_dart/unorm_dart.dart' as unicode;

import 'database.dart';
import 'media.dart';

const catalogBase =
    'https://raw.githubusercontent.com/syiirs/dsh-movie-downloads/catalog/';

class CatalogSync {
  CatalogSync({
    required this.database,
    required this.publicKey,
    http.Client? client,
  }) : client = client ?? http.Client();

  final LibraryDatabase database;
  final String publicKey;
  final http.Client client;
  Future<int>? _running;

  Future<int> refresh() =>
      _running ??= _refresh().whenComplete(() => _running = null);

  Future<int> _refresh() async {
    final base = Uri.parse(catalogBase);
    final envelope = await fetchBytes(
      client,
      base.resolve('manifest.json'),
      16 * 1024,
    );
    final manifest = verifiedManifest(envelope, publicKey);
    final size = manifest['size'];
    final hash = manifest['sha256'];
    final count = manifest['count'];
    if (manifest['schema'] != 1 ||
        size is! int ||
        size < 1 ||
        size > 64 * 1024 * 1024 ||
        hash is! String ||
        !RegExp(r'^[a-f0-9]{64}$').hasMatch(hash) ||
        count is! int ||
        count < 1 ||
        count > 50000) {
      throw const FormatException('全网目录清单内容无效');
    }
    if (await database.preference('catalogRevision') == hash &&
        await database.catalogCount() == count) {
      return count;
    }

    final bytes = await fetchBytes(
      client,
      base.resolve('catalog.json.gz'),
      size,
    );
    if (bytes.length != size || sha256.convert(bytes).toString() != hash) {
      throw const FormatException('全网目录校验失败，已保留上次目录');
    }
    final titles = await Isolate.run(() => decodeCatalog(bytes, count));
    await database.replaceCatalog(titles, hash);
    return count;
  }

  void close() => client.close();
}

Map<String, Object?> verifiedManifest(Uint8List bytes, String publicKey) {
  final envelope = jsonDecode(utf8.decode(bytes));
  if (envelope is! Map ||
      envelope['payload'] is! String ||
      envelope['signature'] is! String) {
    throw const FormatException('签名清单格式无效');
  }
  final payload = base64Decode(envelope['payload'] as String);
  final signature = base64Decode(envelope['signature'] as String);
  final key = CryptoUtils.rsaPublicKeyFromPem(publicKey);
  if (!CryptoUtils.rsaVerify(key, payload, signature)) {
    throw const FormatException('签名校验失败');
  }
  return jsonDecode(utf8.decode(payload)) as Map<String, Object?>;
}

List<MediaTitle> decodeCatalog(Uint8List bytes, int expected) {
  final output = _LimitedBytes(64 * 1024 * 1024);
  gzip.decoder.startChunkedConversion(output)
    ..add(bytes)
    ..close();
  final json = jsonDecode(utf8.decode(output.bytes.takeBytes()));
  if (json is! Map ||
      json['items'] is! List ||
      (json['items'] as List).length != expected) {
    throw const FormatException('全网目录条目数不匹配');
  }
  final ratingIndex = json['ratings'];
  final ids = <String>{};
  final titles = <MediaTitle>[];
  for (final value in json['items'] as List) {
    final row = Map<String, Object?>.from(value as Map);
    final id = row['id'];
    if (id is! String || !ids.add(id)) {
      throw const FormatException('全网目录条目 ID 无效或重复');
    }
    final ratingEntry = ratingIndex is Map ? ratingIndex[id] : null;
    if (ratingEntry is List && ratingEntry.length >= 2 && row['score'] is num) {
      final decodedKey = ratingEntry[0] is String
          ? jsonDecode(ratingEntry[0] as String)
          : null;
      final source = RatingSource.parse(ratingEntry[1]);
      if (source != null &&
          decodedKey is List &&
          decodedKey.length == 3 &&
          decodedKey[0] ==
              unicode
                  .nfkc(row['title']?.toString() ?? '')
                  .trim()
                  .replaceAll(RegExp(r'\s+'), ' ') &&
          decodedKey[1] == (row['year'] ?? 0) &&
          decodedKey[2] == row['score']) {
        row['scores'] = <String, Object?>{
          if (row['scores'] case final Map<String, Object?> known) ...known,
          source.label: row['score'],
        };
      }
    }
    titles.add(MediaTitle.fromJson(row));
  }
  return titles;
}

Future<Uint8List> fetchBytes(http.Client client, Uri uri, int limit) async {
  final request = http.Request('GET', uri)..followRedirects = false;
  final response = await client
      .send(request)
      .timeout(const Duration(seconds: 30));
  final body = response.stream.timeout(const Duration(seconds: 30));
  if (response.statusCode != 200 || (response.contentLength ?? 0) > limit) {
    await body.listen(null).cancel();
    throw HttpException('下载失败（HTTP ${response.statusCode}）', uri: uri);
  }
  final output = _LimitedBytes(limit);
  await for (final chunk in body) {
    output.add(chunk);
  }
  return output.bytes.takeBytes();
}

class _LimitedBytes implements Sink<List<int>> {
  _LimitedBytes(this.limit);
  final int limit;
  final bytes = BytesBuilder(copy: false);

  @override
  void add(List<int> chunk) {
    if (bytes.length + chunk.length > limit) {
      throw const FormatException('下载内容超过大小限制');
    }
    bytes.add(chunk);
  }

  @override
  void close() {}
}
