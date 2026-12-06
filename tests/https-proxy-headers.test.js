'use strict';
/**
 * HTTPS 反代安全响应头回归测试（2026-12-06）
 * 背景：Permissions-Policy 写成 microphone=() 会在策略层禁用麦克风，
 * getUserMedia 直接 NotAllowedError: Permission denied，系统权限与壳授权都救不了
 * （线上实测：live.bfjzs.com/h5 返回 microphone=()，APP 录音全挂）。
 * 锁死：microphone 必须放行同源 (self)，geolocation/camera 保持禁用。
 * 运行：node --test tests/https-proxy-headers.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { SECURITY_HEADERS } = require('../lib/https-proxy');

test('Permissions-Policy 放行同源麦克风，禁用定位与摄像头', () => {
  const pp = SECURITY_HEADERS['permissions-policy'] || '';
  assert.match(pp, /microphone=\(self\)/, 'microphone 必须为 (self)，否则录音/避让全挂');
  assert.doesNotMatch(pp, /microphone=\(\)/, 'microphone=() 会在策略层拒绝 getUserMedia');
  assert.match(pp, /geolocation=\(\)/);
  assert.match(pp, /camera=\(\)/);
});

test('nginx 模板与反代口径一致（microphone=(self)）', () => {
  const conf = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'nginx', 'omnigrowth.conf'), 'utf8');
  const line = conf.split('\n').find((l) => /add_header\s+Permissions-Policy/.test(l)) || '';
  assert.match(line, /microphone=\(self\)/, 'nginx Permissions-Policy 必须放行同源麦克风');
  assert.doesNotMatch(line, /microphone=\(\)/);
});
