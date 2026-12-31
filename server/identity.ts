import { createHash, randomBytes } from 'node:crypto';
import type { Credential } from '../shared/protocol.ts';
import type { RoomStore } from './store.ts';

export type IdentityOptions = {
  development?: boolean;
  legacy?: boolean;
  appId?: string;
  appSecret?: string;
  exchange?: (code: string) => Promise<string>;
};

export class IdentityError extends Error {
  readonly code: 'expired' | 'configuration' | 'forbidden' | 'timeout' | 'unauthenticated';

  constructor(code: IdentityError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export const sessionDuration = 7 * 24 * 60 * 60_000;
export const digest = (credential: string) => createHash('sha256').update(credential).digest('hex');

async function wechatSubject(code: string, options: IdentityOptions) {
  if (options.exchange) return options.exchange(code);
  if (!(options.appId && options.appSecret)) throw new IdentityError('configuration', '微信登录服务尚未配置');
  const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
  url.search = new URLSearchParams({
    appid: options.appId, secret: options.appSecret, js_code: code, grant_type: 'authorization_code',
  }).toString();
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(5500), redirect: 'error' });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new IdentityError('timeout', '微信登录超时，请重试');
    throw new IdentityError('unauthenticated', '微信登录暂不可用，请重试');
  }
  const result = await response.json().catch(() => null) as { openid?: unknown; errcode?: number } | null;
  if (!response.ok || !result || typeof result.openid !== 'string' || !result.openid || result.errcode) {
    if (result?.errcode === 40029 || result?.errcode === 40163) {
      throw new IdentityError('expired', '微信登录凭证已失效，请重试');
    }
    throw new IdentityError('unauthenticated', '微信登录暂不可用，请重试');
  }
  return result.openid;
}

export async function authenticate(store: RoomStore, credential: Credential, options: IdentityOptions) {
  const now = Date.now();
  const wechatApp = options.appId ?? (options.exchange ? 'test' : undefined);
  if (credential.kind === 'resume') {
    const account = store.restoreSession(digest(credential.value), now);
    const validApp = account?.platform === 'dev' ? options.development && account.app === 'local-preview' :
      account?.platform === 'wechat' && account.app === wechatApp;
    if (!account || !validApp) throw new IdentityError('expired', '登录已失效，请重新登录');
    return { id: account.id, profile: account.profile, expiresAt: account.expiresAt, credential: credential.value };
  }
  let subject: string, app: string;
  if (credential.kind === 'dev') {
    if (!options.development) throw new IdentityError('forbidden', '此服务未开放本地预览身份');
    if (!/^[\w-]{24,96}$/.test(credential.value)) throw new IdentityError('unauthenticated', '预览身份无效');
    subject = digest(credential.value);
    app = 'local-preview';
  } else {
    if (!wechatApp) throw new IdentityError('configuration', '微信登录服务尚未配置');
    subject = await wechatSubject(credential.value, options);
    app = wechatApp;
  }
  const account = store.accountFor(credential.kind, app, subject, now);
  const expiresAt = now + sessionDuration;
  const value = randomBytes(32).toString('base64url');
  store.issueSession(account.id, digest(value), expiresAt, now);
  return { ...account, credential: value, expiresAt };
}

export type Authentication = Awaited<ReturnType<typeof authenticate>>;
