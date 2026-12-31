import { isIP } from 'node:net';

const loopback = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const appIdPattern = /^wx[\da-f]{16}$/i;

function stage(value: string): 'development' | 'test' | 'production' {
  if (value === 'development' || value === 'test' || value === 'production') return value;
  throw new Error('MAHJONG_ENV must be development, test, or production');
}

export function serverConfig(env: NodeJS.ProcessEnv) {
  const environment = stage(env.MAHJONG_ENV ?? 'development');
  const host = env.HOST ?? '127.0.0.1';
  const port = Number(env.PORT ?? '4399');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');
  if (environment !== 'development') {
    if (!appIdPattern.test(env.WECHAT_APPID ?? '') || !env.WECHAT_APP_SECRET?.trim()) {
      throw new Error('Test and production require WECHAT_APPID and WECHAT_APP_SECRET');
    }
    if (!env.MAHJONG_DB?.trim() || env.MAHJONG_DB === ':memory:') {
      throw new Error('Test and production require an explicit persistent MAHJONG_DB');
    }
    if (env.MAHJONG_DEV_IDENTITY === '1') throw new Error('Preview identities require a development server');
  }
  return {
    environment, host, port, database: env.MAHJONG_DB ?? '.data/rooms.sqlite',
    identity: {
      development: environment === 'development' && loopback.has(host) && env.MAHJONG_DEV_IDENTITY !== '0',
      legacy: false, appId: env.WECHAT_APPID, appSecret: env.WECHAT_APP_SECRET,
    },
  };
}

export function buildConfig(env: NodeJS.ProcessEnv) {
  if (env.MAHJONG_ENV === 'fixture') {
    return {
      environment: 'fixture', socket: 'wss://integration.invalid/game', appId: 'wx0000000000000000',
      output: 'dist/wechat-device-fixture', local: false,
    } as const;
  }

  const socket = new URL(env.MAHJONG_SOCKET ?? 'ws://127.0.0.1:4399/game');
  const environment = stage(env.MAHJONG_ENV ?? (socket.protocol === 'wss:' ? 'test' : 'development'));
  const local = environment === 'development';
  const appId = env.WECHAT_APPID ?? 'touristappid';
  if (socket.username || socket.password || socket.pathname !== '/game' || socket.search || socket.hash) {
    throw new Error('MAHJONG_SOCKET must point to /game without credentials, query, or fragment');
  }
  if (local) {
    if (socket.protocol !== 'ws:' || !loopback.has(socket.hostname)) throw new Error('Development builds require a loopback WS URL');
    if (appId !== 'touristappid' && !appIdPattern.test(appId)) throw new Error('WECHAT_APPID is invalid');
  } else {
    const hostname = socket.hostname.toLowerCase();
    const placeholder = /(^|\.)(?:example\.(?:com|net|org)|invalid|test|localhost|local)$/.test(hostname);
    if (socket.protocol !== 'wss:' || socket.port || !hostname.includes('.') || hostname.endsWith('.') || isIP(hostname) || placeholder) {
      throw new Error('Device builds require a real WSS hostname on port 443');
    }
    if (!appIdPattern.test(appId) || /^wx0{16}$/i.test(appId)) throw new Error('Device builds require WECHAT_APPID');
  }
  const output = local ? 'dist/wechat' : environment === 'test' ? 'dist/wechat-device' : 'dist/wechat-release';
  return { environment, socket: socket.href, appId, output, local };
}
