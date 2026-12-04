# DSH 影视 Windows 客户端

使用 Flutter 构建的 Windows 影视片库。客户端通过同一个 OpenList 服务访问百度和夸克各自的挂载，用独立 mpv 窗口播放。

重写工作的范围和实测结果见 [验收清单](docs/acceptance.md)。

## 开发与构建

开发环境需要 Flutter 3.50.1 和 Windows C++ 桌面构建工具链。

```text
flutter pub get
dart format --output=none --set-exit-if-changed lib test bin
flutter analyze
flutter test
flutter build windows --release --build-name 2.0.5 --dart-define=DSH_VERSION=2.0.5
```

可以用 `DSH_DATA_DIR` 指向专用测试目录。开发时设置 `DSH_OPENLIST_EXE`、`DSH_MPV_EXE` 和 `DSH_RIFE_EXE` 可使用本机运行组件。设置 `DSH_RUN_LOCAL_SMOKE=1` 会运行实际 OpenList、mpv 和线上签名目录的联测。

## 安装包与发布

使用 NSIS 编译 `installer/dsh_movie.nsi`。定义 `DSH_VERSION`、`DSH_BUILD` 和 `DSH_OUTPUT`，并通过 `DSH_CRT` 指向 x64 MSVC 运行库目录。开发安装测试可定义 `DSH_TEST` 以隔离快捷方式和卸载注册项。

维护者在发布环境用 `bin/sign_release.dart` 签名更新和组件清单，私钥文件路径通过 `DSH_SIGNING_KEY_FILE` 提供。签名清单指向对应的 GitHub Release 安装包或组件压缩包。OpenList 和 mpv 压缩包根目录分别包含 `openlist.exe` 和 `mpv.exe`。RIFE 压缩包包含 `python312/python.exe` 和对应的 VapourSynth、DirectML 运行库。发布时需要保留第三方组件的许可与来源说明。

Flutter Windows 预览版在独立的更新通道发布。[GitHub 预览版](https://github.com/syiirs/dsh-movie-downloads/releases/tag/flutter-v2.0.5)
