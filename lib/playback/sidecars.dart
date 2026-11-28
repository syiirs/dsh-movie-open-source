import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;
import 'package:xml/xml.dart';

import '../library/cloud.dart';

Future<({File? subtitle, File? comments})> loadSidecars(
  OpenListApi api,
  String auth,
  CloudFile file,
  Directory temporary,
  int index, {
  required bool subtitles,
  required bool danmaku,
}) async {
  final parent = p.posix.dirname(file.path);
  final basename = p.posix.basenameWithoutExtension(file.path);
  final rows = await api.list(parent, auth);
  String? subtitle;
  String? comments;
  for (final item in rows) {
    final name = item['name'] as String;
    if (item['is_dir'] == true || name.contains(RegExp(r'[/\\]'))) continue;
    final lower = name.toLowerCase();
    if (danmaku && lower == '$basename.xml'.toLowerCase()) comments = name;
    if (subtitles &&
        subtitle == null &&
        lower.startsWith('$basename.'.toLowerCase()) &&
        {'.ass', '.ssa', '.srt', '.vtt'}.contains(p.posix.extension(lower))) {
      subtitle = name;
    }
  }
  Future<List<int>> load(String name) async {
    final url = await api.signedPlayback('$parent/$name', auth);
    final client = http.Client();
    try {
      final response = await client
          .send(http.Request('GET', url))
          .timeout(const Duration(seconds: 12));
      final data = <int>[];
      if (response.statusCode != 200) throw const FormatException('字幕或弹幕暂不可读取');
      await for (final block in response.stream.timeout(
        const Duration(seconds: 12),
      )) {
        if (data.length + block.length > 6 * 1024 * 1024) {
          throw const FormatException('附属文件过大');
        }
        data.addAll(block);
      }
      return data;
    } finally {
      client.close();
    }
  }

  File? subtitleFile;
  File? commentsFile;
  if (subtitle != null) {
    try {
      final bytes = await load(subtitle);
      subtitleFile = await File(
        p.join(temporary.path, 'sub-$index${p.extension(subtitle)}'),
      ).writeAsBytes(bytes);
    } on Exception {
      // Playback remains available if a single sidecar cannot be fetched.
    }
  }
  if (comments != null) {
    try {
      final text = renderDanmaku(
        utf8.decode(await load(comments), allowMalformed: true),
      );
      commentsFile = await File(p.join(temporary.path, 'danmaku-$index.ass'))
          .writeAsString(text);
    } on Exception {
      // Malformed or missing comments do not affect the video.
    }
  }
  return (subtitle: subtitleFile, comments: commentsFile);
}

String renderDanmaku(String xml) {
  final entries = <(double, int, String)>[];
  for (final node in XmlDocument.parse(xml).findAllElements('d').take(20000)) {
    final fields = (node.getAttribute('p') ?? '').split(',');
    if (fields.length < 2) continue;
    final time = double.tryParse(fields[0]);
    final mode = int.tryParse(fields[1]);
    if (time == null ||
        !time.isFinite ||
        time < 0 ||
        time > 100000 ||
        mode == null ||
        !{1, 4, 5}.contains(mode)) {
      continue;
    }
    final text = node.innerText.replaceAll(RegExp(r'[{}\\\r\n]'), ' ').trim();
    if (text.isEmpty) continue;
    entries.add((time, mode, String.fromCharCodes(text.runes.take(160))));
  }
  entries.sort((a, b) => a.$1.compareTo(b.$1));
  final out = StringBuffer('''[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
WrapStyle: 2

[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Comment,Microsoft YaHei,28,&H00FFFFFF,&H00FFFFFF,&H60000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,7,0,0,0,1

[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
''');
  final laneUntil = List<double>.filled(10, 0);
  for (final (start, mode, text) in entries) {
    final lane = laneUntil.indexWhere((until) => until <= start);
    if (lane < 0) continue;
    laneUntil[lane] = start + 2.2;
    final y = mode == 4 ? 580 - lane * 32 : 45 + lane * 32;
    final position = mode == 1
        ? '{\\move(1290,$y,-700,$y)}'
        : '{\\an8\\pos(640,$y)}';
    out.writeln(
      'Dialogue: 0,${_time(start)},${_time(start + 6)},Comment,,0,0,0,,$position$text',
    );
  }
  return out.toString();
}

String _time(double seconds) {
  final total = (seconds * 100).round();
  String digits(int number) => number.toString().padLeft(2, '0');
  return '${total ~/ 360000}:${digits(total ~/ 6000 % 60)}:${digits(total ~/ 100 % 60)}.${digits(total % 100)}';
}
