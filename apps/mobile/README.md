# DSH 影视手机伴侣

电脑与手机连接同一局域网，在电脑客户端的「设置 → 手机遥控与播放」开启连接。将显示的电脑地址与六位配对码填入手机。电脑客户端开启期间，手机可以浏览网盘和全网影视目录、遥控电脑 mpv，或在手机上播放网盘影片。

手机原画播放由 media_kit 提供。弹幕从网盘视频旁的同名 XML 读取，例如 `第01集.mp4` 对应 `第01集.xml`。

在本目录使用 Flutter 3.50 或更新版本构建。

```sh
flutter pub get
flutter analyze
flutter test
flutter build apk --release --target-platform android-arm64 --split-per-abi
```

Android 预览包使用调试密钥签名。iOS 构建在安装 Xcode 的 macOS 上执行 `flutter build ios`，真机安装需要为 Runner 配置签名。
