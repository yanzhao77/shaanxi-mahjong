import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { attachGameService } from './service.ts';
import { RoomStore } from './store.ts';
import type { Timing } from './rooms.ts';
import type { newRound } from './rules.ts';
import type { IdentityOptions } from './identity.ts';

const preview = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/assets/font.ttf', ['assets/font.ttf', 'font/ttf']],
]);

export function createGameServer(path: string, timing?: Timing, deal?: typeof newRound, identity?: IdentityOptions) {
  const store = new RoomStore(path);
  const http = createServer(async (request, response) => {
    const pathname = request.url?.split('?')[0] ?? '/';
    if (pathname === '/health') {
      const ok = store.healthy();
      response.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify({ ok }));
      return;
    }
    const asset = preview.get(pathname) ?? (/^\/assets\/icons\/[a-z0-9-]+\.png$/.test(pathname)
      ? [pathname.slice(1), 'image/png'] : /^\/assets\/audio\/(fx|voice-cn|voice-sx)\/[a-z0-9-]+\.wav$/.test(pathname)
        ? [pathname.slice(1), 'audio/wav'] : undefined);
    if (!asset || request.method !== 'GET') {
      response.writeHead(404).end();
      return;
    }
    try {
      const body = await readFile(fileURLToPath(new URL(`../dist/preview/${asset[0]}`, import.meta.url)));
      response.writeHead(200, { 'content-type': asset[1], 'cache-control': 'no-cache' }).end(body);
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('请先运行 npm run build 生成预览。');
    }
  });
  const sockets = new WebSocketServer({ server: http, path: '/game', maxPayload: 2048 });
  const stop = attachGameService(sockets, store, timing, deal, identity);
  const close = () => new Promise<void>((resolve, reject) => {
    stop();
    sockets.close();
    http.close(error => {
      store.close();
      if (error) reject(error);
      else resolve();
    });
  });
  return { http, close };
}
