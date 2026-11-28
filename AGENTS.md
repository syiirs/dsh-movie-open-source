# 开发约定

- 使用 Node.js 26 和独立项目目录。首次取依赖只在自己的独立副本运行。
- 调整界面、接口和播放时使用合成夹具。需要真网盘联测时，由用户明确提供测试目录。
- 运行 `node scripts/check-bom.mjs`、`npm run typecheck`、`npm test` 和 `npm run build:web`。
- Windows PowerShell 5.1 脚本使用 UTF-8 BOM。
- SQLite 是派生库。目录同步、换片和改名通过服务器的统一写入口更新快照。
- 账号、接口密钥、网盘路径、播放历史、备份和发布私钥保存在工作副本之外或受忽略规则保护的资料目录。
