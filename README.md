# DSH 影视

DSH 影视是 Windows 本地影视片库。连接自己的百度或夸克网盘后，可以浏览影片、查看分集，并用独立 mpv 窗口播放。Flutter 手机伴侣可以在同一局域网浏览片库、遥控播放器，以及播放网盘影片。

## 下载和使用

- [Windows 正式版](https://github.com/syiirs/dsh-movie-downloads/releases/latest)
- [Android ARM64 预览版](https://github.com/syiirs/dsh-movie-downloads/releases/tag/v1.3.0)

首次启动后，在「设置 → 连接网盘并选择影片目录」添加自己的授权。网盘影片和播放历史保存在本机资料目录。Windows 客户端可在「设置 → 检查更新」安装经过签名校验的新版。

手机与电脑连接同一局域网。在电脑「设置 → 手机遥控与播放」开启连接，在手机输入电脑地址和六位配对码。手机原画播放读取视频旁的同名 XML 弹幕文件。

## 开发

本仓库从 Windows 1.3.1 的代码建立，包含可重复生成的合成测试资料。Node.js 26 推荐用于开发和运行。

```sh
npm install
node scripts/check-bom.mjs
npm run typecheck
npm test
npm run build:web
```

在 Windows 上运行 `powershell -NoProfile -File scripts/dev-serve.ps1 -Port 5301`，使用本地夹具查看页面。运行 `node scripts/make-fixture.mjs` 可以重新生成夹具。

| 目录 | 用途 |
| --- | --- |
| `apps/web` | Vue 片库、详情和设置 |
| `apps/server` | Node HTTP 服务、SQLite 片库、网盘与播放 |
| `apps/electron` | Windows 客户端、局域网遥控和软件更新 |
| `apps/mobile` | Flutter 手机伴侣 |
| `packages/shared` | 共用类型、片库规则和播放协议 |

Windows 安装器通过 `scripts/desktop-package.ps1` 构建，需要 .NET 8 SDK 及脚本指定的 Electron、Node、OpenList、mpv 等工具。使用 `-ToolsDir`、`-ElectronDir` 指向自己的工具目录。维护者打包公开更新时应继续使用现有可信的签名密钥。手机构建见 [Flutter 说明](apps/mobile/README.md)。

## 许可证

本项目原创源码使用 [MIT 许可证](LICENSE)。Windows 安装包内第三方组件的来源和许可证见 [第三方说明](docs/DESKTOP-THIRD-PARTY.md)。片库内容由用户自行配置。
