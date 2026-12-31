import assert from 'node:assert/strict';
import test from 'node:test';
import { authenticate } from '../server/identity.ts';
import { RoomStore } from '../server/store.ts';

const dev = { kind: 'dev', value: 'production-isolation-local-browser' } as const;
const wechat = { kind: 'wechat', value: 'single-use-code' } as const;
const exchange = async () => 'test-openid';

test('pre-existing developer sessions can resume locally and cannot resume in a public deployment', async () => {
  const store = new RoomStore(':memory:');
  try {
    const previous = await authenticate(store, dev, { development: true });
    const credential = { kind: 'resume', value: previous.credential } as const;
    const restored = await authenticate(store, credential, { development: true });
    assert.equal(restored.id, previous.id);
    await assert.rejects(authenticate(store, credential, { development: false, appId: 'wx-public', exchange }), { code: 'expired' });
  } finally {
    store.close();
  }
});

test('a WeChat session resumes only within its issuing application', async () => {
  const store = new RoomStore(':memory:');
  try {
    const previous = await authenticate(store, wechat, { appId: 'wx-test', exchange });
    const credential = { kind: 'resume', value: previous.credential } as const;
    const restored = await authenticate(store, credential, { appId: 'wx-test', exchange });
    assert.equal(restored.id, previous.id);
    await assert.rejects(authenticate(store, credential, { appId: 'wx-public', exchange }), { code: 'expired' });
    await assert.rejects(authenticate(store, credential, {}), { code: 'expired' });
  } finally {
    store.close();
  }
});
