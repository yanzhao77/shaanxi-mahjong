import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Resvg } from '@resvg/resvg-js';
import { buildConfig } from '../shared/environment.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const page = 'dist/preview';
const settings = buildConfig(process.env);

process.chdir(root);
const config = JSON.parse(await readFile('minigame/project.config.json', 'utf8'));
config.appid = settings.appId;
config.setting.urlCheck = !settings.local;
const drawing = await readFile('client/draw.ts', 'utf8');
const icons = drawing.match(/export const iconNames = \[([^\]]+)\]/)?.[1].match(/[a-z][a-z\d-]*/g);
if (!icons?.length) throw new Error('No Canvas icons were found');
const colors = { light: '#fff0cb', dark: '#17392e' };
const voiceFiles = [...Array.from({ length: 27 }, (_, i) => `tile-${i}.wav`), 'pung.wav', 'kong.wav', 'win.wav'];
const dialectFiles = await readdir('assets/audio/voice-sx').catch(error => {
  if (error.code === 'ENOENT') return [];
  throw error;
});
const hasDialect = voiceFiles.every(file => dialectFiles.includes(file));
const effects = (await readdir('assets/audio/fx')).filter(file => /^[a-z0-9-]+\.wav$/.test(file));

await mkdir('dist', { recursive: true });
const staging = await mkdtemp('dist/.build-');
const game = `${staging}/game`;
const preview = `${staging}/preview`;

async function assets(target) {
  const files = [
    'font.ttf', 'OFL.txt', 'ARTWORK.md', ...effects.map(file => `audio/fx/${file}`),
    ...voiceFiles.map(file => `audio/voice-cn/${file}`),
    ...(hasDialect ? voiceFiles.map(file => `audio/voice-sx/${file}`) : []),
  ];
  for (const directory of ['icons', 'audio/fx', 'audio/voice-cn', ...(hasDialect ? ['audio/voice-sx'] : [])]) {
    await mkdir(`${target}/assets/${directory}`, { recursive: true });
  }
  await Promise.all([
    ...files.map(file => cp(`assets/${file}`, `${target}/assets/${file}`)),
    cp('node_modules/lucide-static/LICENSE', `${target}/assets/ICONS-LICENSE.txt`),
    ...icons.map(async name => {
      const svg = await readFile(`node_modules/lucide-static/icons/${name}.svg`, 'utf8');
      for (const [tone, color] of Object.entries(colors)) {
        const image = new Resvg(svg.replace('currentColor', color), { fitTo: { mode: 'width', value: 72 } });
        await writeFile(`${target}/assets/icons/${name}-${tone}.png`, image.render().asPng());
      }
    }),
  ]);
}

async function publish(source, target, keepPrivateConfig = false) {
  const previous = `${source}-previous`;
  if (keepPrivateConfig) {
    await cp(`${target}/project.private.config.json`, `${source}/project.private.config.json`).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  const hadPrevious = await rename(target, previous).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  try {
    await rename(source, target);
  } catch (error) {
    if (hadPrevious) await rename(previous, target);
    throw error;
  }
}

try {
  await assets(game);
  await Promise.all([
    build({
      entryPoints: ['client/wechat.ts'], outfile: `${game}/game.js`, bundle: true, format: 'iife',
      target: 'es2019', minify: true, define: {
        MAHJONG_SOCKET: JSON.stringify(settings.socket),
        MAHJONG_LOCAL_LOGIN: JSON.stringify(settings.local && settings.appId === 'touristappid'),
        MAHJONG_DIALECT: JSON.stringify(hasDialect),
      },
    }),
    writeFile(`${game}/project.config.json`, JSON.stringify(config, null, 2) + '\n'),
    cp('minigame/game.json', `${game}/game.json`),
  ]);
  const files = await readdir(game, { recursive: true, withFileTypes: true });
  const sizes = await Promise.all(files.filter(file => file.isFile()).map(file => stat(`${file.parentPath}/${file.name}`)));
  const bytes = sizes.reduce((total, file) => total + file.size, 0);
  const budget = 2 * 1024 * 1024;
  if (bytes > budget) throw new Error(`Mini Game package uses ${bytes} bytes, above the ${budget} byte project budget`);
  if (settings.local) {
    await assets(preview);
    await Promise.all([
      build({ entryPoints: ['client/browser.ts'], outfile: `${preview}/app.js`, bundle: true, target: 'es2022', minify: true,
        define: { MAHJONG_DIALECT: JSON.stringify(hasDialect) } }),
      cp('preview/index.html', `${preview}/index.html`),
      cp('preview/style.css', `${preview}/style.css`),
    ]);
    await publish(preview, page);
  }
  await publish(game, settings.output, settings.local);
  console.log(`微信小游戏 (${settings.environment}) → ${settings.output} · ${bytes} bytes · 陕西方言 ${hasDialect ? '已打包' : '未提供'}`);
  if (settings.local) console.log(`浏览器预览 → ${page}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
