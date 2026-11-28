import 'dart:convert';
import 'dart:ffi';
import 'dart:io';
import 'dart:typed_data';

import 'package:ffi/ffi.dart';
import 'package:path/path.dart' as p;
import 'package:win32/win32.dart';

/// Stores credentials scoped to the Windows account that configured the app.
class SecretStore {
  SecretStore(this.directory);
  final Directory directory;

  File _entry(String key) {
    if (!RegExp(r'^[a-z0-9_]+$').hasMatch(key)) throw ArgumentError.value(key);
    return File(p.join(directory.path, '$key.bin'));
  }

  Future<String?> read({required String key}) async {
    final file = _entry(key);
    if (!await file.exists()) return null;
    return utf8.decode(_protect(await file.readAsBytes(), false));
  }

  Future<void> write({required String key, required String value}) async {
    await directory.create(recursive: true);
    final file = _entry(key);
    final temp = File('${file.path}.tmp');
    await temp.writeAsBytes(_protect(utf8.encode(value), true), flush: true);
    await temp.rename(file.path);
  }

  Uint8List _protect(List<int> value, bool encrypt) {
    if (!Platform.isWindows) throw UnsupportedError('凭据存储仅适用于 Windows');
    const noPrompt = 1;
    final input = calloc<CRYPT_INTEGER_BLOB>();
    final output = calloc<CRYPT_INTEGER_BLOB>();
    final buffer = calloc<Uint8>(value.isEmpty ? 1 : value.length);
    try {
      buffer.asTypedList(value.length).setAll(0, value);
      input.ref.cbData = value.length;
      input.ref.pbData = buffer;
      final result = encrypt
          ? CryptProtectData(input, null, null, null, noPrompt, output)
          : CryptUnprotectData(input, null, null, null, noPrompt, output);
      if (!result.value) throw StateError('Windows 凭据加密或解密失败');
      return Uint8List.fromList(
        output.ref.pbData.asTypedList(output.ref.cbData),
      );
    } finally {
      buffer.asTypedList(value.length).fillRange(0, value.length, 0);
      if (output.ref.pbData != nullptr) {
        output.ref.pbData
            .asTypedList(output.ref.cbData)
            .fillRange(0, output.ref.cbData, 0);
        LocalFree(HLOCAL(output.ref.pbData.cast()));
      }
      calloc.free(buffer);
      calloc.free(input);
      calloc.free(output);
    }
  }
}
