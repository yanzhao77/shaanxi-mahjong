import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Resvg } from '@resvg/resvg-js';

const root = fileURLToPath(new URL('../', import.meta.url));
const page = 'dist/preview';
const socket = new URL(process.env.MAHJONG_SOCKET ?? 'ws://127.0.0.1:4399/game');
const appid = process.env.WECHAT_APPID ?? 'touristappid';
const local = socket.protocol === 'ws:' && ['localhost', '127.0.0.1'].includes(socket.hostname);
const game = local ? 'dist/wechat' : 'dist/wechat-device';
if (!local && socket.protocol !== 'wss:') {
  throw new Error('MAHJONG_SOCKET must be a WSS URL or a local WebSocket URL');
}
if (appid !== 'touristappid' && !/^wx[\da-f]{16}$/i.test(appid)) throw new Error('WECHAT_APPID is invalid');
if (!local && appid === 'touristappid') throw new Error('The device build requires WECHAT_APPID');

process.chdir(root);
await mkdir(`${game}/assets/icons`, { recursive: true });
await mkdir(`${page}/assets/icons`, { recursive: true });
const config = JSON.parse(await readFile('minigame/project.config.json', 'utf8'));
config.appid = appid;
config.setting.urlCheck = !local;
const drawing = await readFile('client/draw.ts', 'utf8');
const icons = drawing.match(/export const iconNames = \[([^\]]+)\]/)?.[1].match(/[a-z][a-z\d-]*/g);
if (!icons?.length) throw new Error('No Canvas icons were found');
const colors = { light: '#fff0cb', dark: '#17392e' };

const jobs = [
  build({
    entryPoints: ['client/wechat.ts'], outfile: `${game}/game.js`, bundle: true, format: 'iife',
    target: 'es2019', minify: true, define: { MAHJONG_SOCKET: JSON.stringify(socket.href) },
  }),
  build({ entryPoints: ['client/browser.ts'], outfile: `${page}/app.js`, bundle: true, target: 'es2022', minify: true }),
  writeFile(`${game}/project.config.json`, JSON.stringify(config, null, 2) + '\n'),
  cp('minigame/game.json', `${game}/game.json`),
  cp('preview/index.html', `${page}/index.html`),
  cp('preview/style.css', `${page}/style.css`),
];
for (const target of [game, page]) {
  jobs.push(cp('assets/font.ttf', `${target}/assets/font.ttf`));
  jobs.push(cp('assets/OFL.txt', `${target}/assets/OFL.txt`));
  jobs.push(cp('node_modules/lucide-static/LICENSE', `${target}/assets/ICONS-LICENSE.txt`));
}
for (const name of icons) {
  const svg = await readFile(`node_modules/lucide-static/icons/${name}.svg`, 'utf8');
  for (const [tone, color] of Object.entries(colors)) {
    const image = new Resvg(svg.replace('currentColor', color), { fitTo: { mode: 'width', value: 72 } });
    const png = image.render().asPng();
    for (const target of [game, page]) jobs.push(writeFile(`${target}/assets/icons/${name}-${tone}.png`, png));
  }
}
await Promise.all(jobs);
console.log(`微信小游戏 → ${game} · 浏览器预览 → ${page}`);
