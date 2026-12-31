# 陕西麻将 2.1 · 西安推倒胡

一款竖屏微信麻将小游戏。想练手，可以和三台人机打一局。约上牌友，可以开四人房，从第一把打到整场结算。大厅以西安钟楼、城墙和秦岭为背景，牌桌采用高对比牌面和绿色桌布。

[本机试玩](#本机试玩) · [玩法与牌例](docs/首版规格与验收.md) · [2.1 验收记录](docs/陕西麻将2.1发布前优化与验收.md) · [部署与回滚](docs/部署备份与回滚.md)

## 界面预览

| 大厅 | 对局 | 单局结算 |
| :---: | :---: | :---: |
| <img src="docs/screenshots/lobby.webp" width="210" alt="陕西麻将大厅，显示西安钟楼和开房入口"> | <img src="docs/screenshots/table.webp" width="210" alt="四人麻将牌桌，显示四家信息、牌河和手牌"> | <img src="docs/screenshots/settlement.webp" width="210" alt="单局结算，显示结果、得分和账单"> |

以上为 2.1 浏览器实测画面，视口为 402 × 874。

<details>
<summary>查看改版前后对照</summary>

![大厅、牌桌、单局结算与整场总结的改版前后对照](docs/screenshots/before-after.webp)

</details>

## 怎么玩

- **人机练习** · 和三台人机练习西安推倒胡，熟悉碰、杠、胡和轮庄。
- **四人好友房** · 默认打 4 局，也可以选 8 局、16 局或不限局。支持房号和微信分享进房。
- **观战与补位** · 观众可以主动排队补位。局中断线保座，换设备可以确认接管。
- **结算与战绩** · 查看每局账单、整场总结和个人战绩。重新进入后仍能查询历史记录。

2.1 修复了结束房间占用开房名额、旧投票跨局生效、断线后无法重试保存资料或退出的问题。牌桌加入发牌、摸牌、出牌反馈和普通话合成报牌，支持静音和减少动效。陕西方言选项随完整且通过听审的素材启用。详见 [2.1 验收记录](docs/陕西麻将2.1发布前优化与验收.md)和[素材说明](assets/ARTWORK.md)。

## 本机试玩

使用 **Node.js 24 或更新版本**。在项目目录运行：

```sh
npm ci
npm run build
npm start
```

打开 [浏览器预览](http://127.0.0.1:4399/)，或在微信开发者工具手动导入 `dist/wechat` 运行模拟器。用四个独立浏览器上下文模拟四人好友房，同一浏览器配置下的普通标签页共用本地身份。

<details>
<summary>使用 4413 端口和独立数据库</summary>

```sh
MAHJONG_SOCKET=ws://127.0.0.1:4413/game npm run build
PORT=4413 MAHJONG_DB=.data/mahjong-2.1-preview.sqlite npm start
```

启动后打开 [2.1 本机交付预览](http://127.0.0.1:4413/)。

</details>

## 微信联调与部署

| 环境 | 构建产物 | 用途 |
| --- | --- | --- |
| `development` | `dist/wechat`、`dist/preview` | 本机模拟器和浏览器 |
| `test` | `dist/wechat-device` | 微信真机联调 |
| `production` | `dist/wechat-release` | 正式环境 |
| `fixture` | `dist/wechat-device-fixture` | 离线检查设备包结构 |

真机联调使用授权的 `WECHAT_APPID` 和真实的 `MAHJONG_SOCKET`，地址为 `wss://域名/game`。将两项注入构建环境后运行：

```sh
MAHJONG_ENV=test npm run build
```

联调服务使用独立 SQLite 库，`WECHAT_APP_SECRET` 只通过服务端环境注入。服务提供 `/health` 和 `/game`。配置项见 [环境模板](.env.example)，WSS 代理、数据库迁移前备份、恢复与回滚见 [部署文档](docs/部署备份与回滚.md)。

当前已完成本机浏览器与构建验收。微信开发者工具仍需手动导入编译，四机联调和公众平台账号项待验。详见 [发布前验收记录](docs/陕西麻将2.1发布前优化与验收.md)。

## 开发与验证

```sh
npm run check
npm test
npm run build
npm run test:ui
git diff --check
```

浏览器测试默认用本机 Chrome，可用 `BROWSER_CHANNEL` 切换浏览器渠道，用 `MAHJONG_SCREENSHOTS` 指定截图目录。运行 `npm run test:soak` 可复验多房间长时运行。

[首版规则与牌例](docs/首版规格与验收.md) · [2.0 重构规格](docs/陕西麻将2.0重构开发文档.md) · [2.1 验收记录](docs/陕西麻将2.1发布前优化与验收.md)
