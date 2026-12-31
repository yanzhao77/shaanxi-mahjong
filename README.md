# 陕西麻将 · 西安推倒胡

微信小游戏，支持三台人机练习、四人好友房、断线重连、结算和续局。使用 108 张西安推倒胡试打规则，计分及牌例见[首版规格](docs/首版规格与验收.md)。

## 本机运行

需要 Node.js 24 或更新版本。在项目目录运行以下命令。

```sh
npm ci
npm run build
npm start
```

本机服务默认监听 `127.0.0.1:4399`，提供浏览器预览和 `/game` WebSocket。微信开发者工具本机模拟器直接导入 `dist/wechat`，其中包含 `game.json`、`game.js` 和本地测试配置。项目根目录也能编译，根配置的 `miniprogramRoot` 指向 `dist/wechat/`。根项目若启用了 socket 合法域名校验，使用独立的本地模拟器工程。

房间存到 `.data/rooms.sqlite`。在好友房分别用四个设备或四个独立浏览器会话加入，同一浏览器的普通标签页共用座位。空闲房间保留 24 小时。

## 真机联调

用已授权的小游戏 AppID 和测试服务的 WSS 地址构建。服务端可通过 `HOST`、`PORT`、`MAHJONG_DB` 配置监听地址和持久化位置。由测试环境的 TLS 代理将 `/game` 升级并转发到 Node 进程，在微信管理后台设置 socket 合法域名。

```sh
WECHAT_APPID=你的小游戏AppID MAHJONG_SOCKET=wss://你的测试域名/game npm run build
```

真机构建输出到 `dist/wechat-device`。导入该目录后从工具发起预览。四部手机分别入座、准备，分别测试微信分享卡片和手输房号进房。让一人切后台再回来，核对手牌恢复和四家分数，再确认续局。计分和轮庄的地方约定由目标牌友现场确认。

## 验证

```sh
npm run check
npm test
npm run build
npm run test:ui
```

界面测试默认使用本机 Chrome，可通过 `BROWSER_CHANNEL` 指定 Playwright 支持的浏览器渠道。截图在 `test-results/`。
