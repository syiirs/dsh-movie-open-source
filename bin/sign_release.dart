import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:basic_utils/basic_utils.dart';
import 'package:crypto/crypto.dart';

Future<void> main(List<String> args) async {
  if (args.isEmpty || !{'installer', 'components'}.contains(args.first)) {
    stderr.writeln('installer <版本> <安装包> <下载地址> <输出清单> [更新说明文件]');
    stderr.writeln('components <输出清单> <组件名> <zip> <下载地址> ...');
    exitCode = 64;
    return;
  }
  final keyFile = Platform.environment['DSH_SIGNING_KEY_FILE'];
  if (keyFile == null || keyFile.isEmpty) {
    throw StateError('请通过 DSH_SIGNING_KEY_FILE 提供私钥文件路径');
  }
  final key = CryptoUtils.rsaPrivateKeyFromPem(
    await File(keyFile).readAsString(),
  );
  final Map<String, Object?> manifest;
  final String output;
  if (args.first == 'installer') {
    if (args.length < 5 ||
        args.length > 6 ||
        !RegExp(r'^\d{1,5}\.\d{1,5}\.\d{1,5}$').hasMatch(args[1])) {
      throw const FormatException('安装包参数或版本无效');
    }
    manifest = {
      'schema': 2,
      'platform': 'windows-x64',
      'version': args[1],
      'installer': await _asset(args[2], args[3]),
      'notes': args.length == 6 ? await File(args[5]).readAsString() : '',
    };
    output = args[4];
  } else {
    if (args.length < 5 || (args.length - 2) % 3 != 0) {
      throw const FormatException('组件清单参数无效');
    }
    final records = <String, Object?>{};
    for (var i = 2; i < args.length; i += 3) {
      if (!{'openlist', 'mpv', 'rife', 'ffprobe'}.contains(args[i]) ||
          records.containsKey(args[i])) {
        throw const FormatException('组件名无效或重复');
      }
      records[args[i]] = await _asset(args[i + 1], args[i + 2]);
    }
    output = args[1];
    manifest = {'schema': 1, 'platform': 'windows-x64', 'components': records};
  }
  final payload = Uint8List.fromList(utf8.encode(jsonEncode(manifest)));
  final signature = CryptoUtils.rsaSign(key, payload);
  final envelope = jsonEncode({
    'payload': base64Encode(payload),
    'signature': base64Encode(signature),
  });
  await File(output).writeAsString(envelope, flush: true);
  stdout.writeln(output);
}

Future<Map<String, Object?>> _asset(String local, String download) async {
  final uri = Uri.parse(download);
  if (uri.scheme != 'https' ||
      uri.userInfo.isNotEmpty ||
      !{'github.com', 'raw.githubusercontent.com'}.contains(uri.host)) {
    throw const FormatException('发布资源需要 GitHub 的 HTTPS 地址');
  }
  final file = File(local);
  final hash = await sha256.bind(file.openRead()).first;
  return {
    'url': download,
    'size': await file.length(),
    'sha256': hash.toString(),
  };
}
