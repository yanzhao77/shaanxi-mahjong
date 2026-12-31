import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildConfig, serverConfig } from '../shared/environment.ts';

const device = { WECHAT_APPID: 'wx0123456789abcdef', MAHJONG_SOCKET: 'wss://mahjong.service.cn/game' };

test('2.1 服务环境显式校验配置，开发身份只允许回环开发进程', () => {
  assert.equal(serverConfig({}).identity.development, true);
  assert.equal(serverConfig({ HOST: '0.0.0.0' }).identity.development, false);
  assert.throws(() => serverConfig({ MAHJONG_ENV: 'prod' }), /MAHJONG_ENV/);
  assert.throws(() => serverConfig({ MAHJONG_ENV: 'production' }), /WECHAT_APPID/);
  const env = { WECHAT_APPID: device.WECHAT_APPID, WECHAT_APP_SECRET: 'fixture-only' };
  assert.throws(() => serverConfig({ ...env, MAHJONG_ENV: 'test', MAHJONG_DB: ':memory:' }), /persistent/);
  assert.throws(() => serverConfig({ ...env, MAHJONG_ENV: 'test', MAHJONG_DB: '/data/test.sqlite', MAHJONG_DEV_IDENTITY: '1' }), /development/);
  assert.equal(serverConfig({ ...env, MAHJONG_ENV: 'test', MAHJONG_DB: '/data/test.sqlite' }).identity.development, false);
});

test('2.1 设备包配置拒绝占位与非 WSS 地址，测试、生产及离线检查各用独立目录', () => {
  assert.equal(buildConfig({}).output, 'dist/wechat');
  assert.equal(buildConfig(device).output, 'dist/wechat-device');
  assert.equal(buildConfig({ ...device, MAHJONG_ENV: 'production' }).output, 'dist/wechat-release');
  assert.equal(buildConfig({ MAHJONG_ENV: 'fixture' }).output, 'dist/wechat-device-fixture');
  for (const address of ['ws://127.0.0.1/game', 'wss://game.example.com/game', 'wss://127.0.0.1/game',
    'wss://pass@mahjong.service.cn/game', 'wss://mahjong.service.cn/game?token=abc', 'wss://mahjong.service.cn:4433/game']) {
    assert.throws(() => buildConfig({ ...device, MAHJONG_ENV: 'production', MAHJONG_SOCKET: address }), /MAHJONG_SOCKET|WSS/);
  }
});
