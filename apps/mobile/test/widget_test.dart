import 'package:dsh_companion/client.dart';
import 'package:dsh_companion/main.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('未配对时显示电脑连接表单', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(const DshCompanion());
    await tester.pumpAndSettle();
    expect(find.text('电脑地址'), findsOneWidget);
    expect(find.text('六位配对码'), findsOneWidget);
    expect(find.text('配对连接'), findsOneWidget);
  });

  test('只接受带端口的私有 IPv4 地址', () {
    expect(
      CompanionClient.parseAddress('192.168.1.2:5389').host,
      '192.168.1.2',
    );
    for (final invalid in [
      'https://example.com:443',
      'http://1.1.1.1:5389',
      'http://192.168.1.2:5389/admin',
      '10.0.0.2',
    ]) {
      expect(
        () => CompanionClient.parseAddress(invalid),
        throwsA(isA<CompanionException>()),
      );
    }
  });
}
