import 'dart:convert';
import 'dart:isolate';
import 'dart:math';

import 'package:cryptography/cryptography.dart';

const _context = 'DSH-Movie-config-v1';

Future<String> encodeConfig(Map<String, Object?> config, {String? password}) {
  final text = jsonEncode(config);
  return password == null
      ? Future.value(jsonEncode({'format': _context, 'settings': config}))
      : Isolate.run(() => _encrypt(text, password));
}

Future<({Map<String, Object?> settings, bool encrypted})> decodeConfig(
  String text, {
  String? password,
}) async {
  if (text.length > 512 * 1024) throw const FormatException('配置文件过大');
  final data = jsonDecode(text);
  if (data is! Map || data['format'] != _context) {
    throw const FormatException('无法识别这份客户端配置');
  }
  if (data['settings'] case final Map<String, Object?> clear) {
    return (settings: clear, encrypted: false);
  }
  if (password == null || password.isEmpty) {
    throw const FormatException('请输入导出时设置的密码');
  }
  return (
    settings: await Isolate.run(() => _decrypt(text, password)),
    encrypted: true,
  );
}

Future<String> _encrypt(String text, String password) async {
  final random = Random.secure();
  final salt = List.generate(24, (_) => random.nextInt(256));
  final nonce = List.generate(12, (_) => random.nextInt(256));
  final key = await _derive(password, salt);
  final protected = await AesGcm.with256bits().encrypt(
    utf8.encode(text),
    secretKey: key,
    nonce: nonce,
    aad: utf8.encode(_context),
  );
  return jsonEncode({
    'format': _context,
    'salt': base64Encode(salt),
    'nonce': base64Encode(protected.nonce),
    'tag': base64Encode(protected.mac.bytes),
    'content': base64Encode(protected.cipherText),
  });
}

Future<Map<String, Object?>> _decrypt(String text, String password) async {
  final data = jsonDecode(text) as Map;
  List<int> get(String field) => base64Decode(data[field] as String);
  final salt = get('salt');
  final nonce = get('nonce');
  final tag = get('tag');
  if (salt.length != 24 || nonce.length != 12 || tag.length != 16) {
    throw const FormatException('配置文件加密格式无效');
  }
  final key = await _derive(password, salt);
  try {
    final clear = await AesGcm.with256bits().decrypt(
      SecretBox(get('content'), nonce: nonce, mac: Mac(tag)),
      secretKey: key,
      aad: utf8.encode(_context),
    );
    return jsonDecode(utf8.decode(clear)) as Map<String, Object?>;
  } on SecretBoxAuthenticationError {
    throw const FormatException('密码不正确或配置文件已损坏');
  }
}

Future<SecretKey> _derive(String password, List<int> salt) => Pbkdf2(
  macAlgorithm: Hmac.sha256(),
  iterations: 210000,
  bits: 256,
).deriveKey(secretKey: SecretKey(utf8.encode(password)), nonce: salt);
