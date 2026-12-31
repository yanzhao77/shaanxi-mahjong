# 陕西麻将 2.0 · 西安推倒胡

微信竖屏小游戏，支持三台人机练习、四人好友房、观战补位、断线和换机恢复、单局与整场结算、个人战绩。规则与牌例见[首版规格](docs/首版规格与验收.md)，2.0 行为和验收见[重构开发文档](docs/陕西麻将2.0重构开发文档.md)。

## 本机运行

需要 Node.js 24 或更新版本。在项目目录运行以下命令。

```sh
npm ci
npm run build
npm start
```

服务默认监听 `127.0.0.1:4399`，提供浏览器预览、`/health` 和 `/game` WebSocket。多个独立浏览器上下文可模拟四位玩家，普通标签页共用本地身份。同一账户在另一台设备上线时需确认接管。微信开发者工具的本机模拟器导入 `dist/wechat`。项目根配置也指向该目录。

需要新端口和独立库时，运行以下命令。同步设置 `MAHJONG_SOCKET` 可让本机模拟器连接新端口。

```sh
MAHJONG_SOCKET=ws://127.0.0.1:4412/game npm run build
PORT=4412 MAHJONG_DB=.data/mahjong-2-preview.sqlite npm start
```

好友房默认 4 局，可选 8、16 局或不限。观众默认仅看，确认「申请补位」后进队列。局中断线保座，主动离桌时在线队首接手，无人排队时由机器人接手。等待开局或续局时保座 90 秒。结算归属、战绩和历史姓名随结算冻结。

## 配置与数据

| 变量 | 用途 |
| --- | --- |
| `HOST`、`PORT` | 监听地址和端口，默认 `127.0.0.1:4399` |
| `MAHJONG_DB` | SQLite 路径，默认 `.data/rooms.sqlite` |
| `MAHJONG_ENV` | 设置为 `production` 时禁用预览身份，即使监听本机地址 |
| `MAHJONG_DEV_IDENTITY` | 本机可设为 `0` 禁用预览身份 |
| `WECHAT_APPID` | 服务端登录应用及设备包配置 |
| `WECHAT_APP_SECRET` | 仅服务端使用的微信密钥 |
| `MAHJONG_SOCKET` | 构建时游戏 WebSocket URL |

当前协议版本为 2，数据库版本为 3。服务启动会在事务中迁移旧房间。旧账号登录后可凭原有效座位或观战凭证认领一次。旧局没有可确认的账户归属时，保留房间中的历史分数和方位。空闲房间保留 24 小时，已结算战绩独立存储。公开环境的战绩保存期限和反馈处理渠道在发布前确认。

升级前用 SQLite 一致性快照备份数据库。用新路径恢复备份，检查 `/health`、登录、旧桌恢复、续局、战绩计数后再安排切换。原数据库仍在写入时可用以下命令生成新备份文件。

```sh
sqlite3 .data/rooms.sqlite "VACUUM INTO '.data/rooms-before-upgrade.sqlite';"
PORT=4412 MAHJONG_DB=.data/rooms-before-upgrade.sqlite npm start
```

## 真机联调

用受授权的小游戏 AppID 和实际测试 WSS 构建。TLS 代理升级并转发 `/game` 到一个 Node 进程。在微信后台配置 socket 合法域名。服务端设 `MAHJONG_ENV=production`，并从服务端环境注入相同应用的 AppID 与密钥。

```sh
WECHAT_APPID=你的小游戏AppID MAHJONG_SOCKET=wss://你的测试域名/game npm run build
```

真机构建输出到 `dist/wechat-device`。验证 AppID、域名、包体和服务环境后再导入开发者工具。按重构文档 E01 至 E06 核对账号、隐私、素材和四机验收。普通话使用合成报声。陕西方言开关随完整且听审通过的素材启用。

## 验证

```sh
npm run check
npm test
npm run build
npm run test:ui
```

界面测试默认使用本机 Chrome，可通过 `BROWSER_CHANNEL` 指定 Playwright 浏览器渠道。基线截图保存在 `test-results/m0/`，2.0 四尺寸截图和首屏计时保存在 `test-results/m8/`。使用 `MAHJONG_SCREENSHOTS` 可以指定另一个输出目录。
