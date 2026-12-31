# 美术素材

- 大厅城墙、钟楼、远山及六张风景头像为本项目原创的 Canvas 2D 绘制，位于 `client/account-screens.ts`。
- 牌面和牌背为本项目 Canvas 2D 绘制，位于 `client/draw.ts`。
- Lucide 图标许可随构建输出为 `assets/ICONS-LICENSE.txt`。
- Mahjong Sans 为项目的游戏字体子集，字体许可见 `assets/OFL.txt`。
- `assets/audio/fx` 为项目用公式合成的原创效果音。普通话资源 `assets/audio/voice-cn` 由 eSpeak NG 1.52.0 的普通话合成器生成，生成步骤见 `scripts/generate-audio.py`。构建只分发 WAV 成品。
- `fx` 包含 `deal`、`draw`、`discard`、`pung`、`kong`、`win`、`self-draw`、`rob-kong`、`tie`、`clock` 共十种短音效。使用 `python3 scripts/generate-audio.py --effects-only` 可重建。
- `voice-cn/tile-0.wav` 至 `tile-26.wav` 按一至九万、一至九饼、一至九条排列，另有 `pung.wav`、`kong.wav`、`win.wav`。陕西方言将听审通过的授权单声道 WAV 放入 `assets/audio/voice-sx/`。缺少任一项时构建不打包方言，也不显示选项。播放单条资源失败时仍保留牌面和动作文字。
