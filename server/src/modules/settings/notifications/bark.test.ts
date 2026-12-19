import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../errors.ts';
import { applyBarkPatch, barkServerProblem, maskDeviceKey, normalizeBark, parseBarkPatch, toBarkView } from './bark.ts';

const KEY = 'AbCdEfGhIjKlMnOpQrSt12';
const isBadRequest = (e: unknown) => e instanceof ApiError && e.statusCode === 400 && e.code === 'invalid_request';

test('maskDeviceKey shows at most the last 4 characters', () => {
  assert.equal(maskDeviceKey(''), '');
  assert.equal(maskDeviceKey('short'), '****');
  assert.equal(maskDeviceKey('elevenchars'), '****');
  assert.equal(maskDeviceKey(KEY), '****St12');
});

test('normalizeBark trims and ignores junk', () => {
  assert.deepEqual(normalizeBark(undefined), { server: '', deviceKey: '' });
  assert.deepEqual(normalizeBark({ server: ' https://api.day.app ', deviceKey: 5 }), { server: 'https://api.day.app', deviceKey: '' });
});

test('barkServerProblem accepts plain http(s) URLs only', () => {
  assert.equal(barkServerProblem('https://api.day.app'), null);
  assert.equal(barkServerProblem('http://100.64.1.2:8080/bark/'), null);
  for (const s of ['api.day.app', 'ftp://x', 'javascript:alert(1)', 'file:///C:/x', 'https://u:p@host', 'https://h/?a=1', 'https://h/#x', `https://h/${'a'.repeat(600)}`]) {
    assert.notEqual(barkServerProblem(s), null, s);
  }
});

test('toBarkView never contains the real key and reports where values come from', () => {
  const none = toBarkView({ server: '', deviceKey: '' }, { barkServer: '', barkDeviceKey: '' });
  assert.deepEqual(none, {
    server: '',
    deviceKey: '',
    deviceKeySet: false,
    configured: false,
    ready: false,
    source: { server: 'none', deviceKey: 'none' },
  });

  const own = toBarkView({ server: 'https://api.day.app', deviceKey: KEY }, { barkServer: '', barkDeviceKey: 'cfgkey' });
  assert.equal(own.deviceKey, '****St12');
  assert.equal(own.deviceKeySet, true);
  assert.equal(own.configured, true);
  assert.deepEqual(own.source, { server: 'settings', deviceKey: 'settings' });
  assert.equal(JSON.stringify(own).includes(KEY), false);

  const fallback = toBarkView({ server: '', deviceKey: '' }, { barkServer: 'https://bark.example', barkDeviceKey: 'cfgkey' });
  assert.equal(fallback.configured, true);
  assert.deepEqual(fallback.source, { server: 'config', deviceKey: 'config' });
  assert.equal(JSON.stringify(fallback).includes('cfgkey'), false);

  const badServer = toBarkView({ server: '', deviceKey: KEY }, { barkServer: 'not a url', barkDeviceKey: '' });
  assert.equal(badServer.configured, false);
  assert.equal(badServer.ready, false);
});

test('toBarkView: ready === configured for any Bark server (third-party, LAN, tailnet); no proxyRequired', () => {
  const cfg = { barkServer: '', barkDeviceKey: '' };
  for (const server of ['https://api.day.app', 'http://192.168.1.20', 'http://100.101.102.103:8080', 'https://pc.tail1234.ts.net']) {
    const v = toBarkView({ server, deviceKey: KEY }, cfg);
    assert.equal(v.configured, true, server);
    assert.equal(v.ready, v.configured, server);
    assert.equal('proxyRequired' in v, false, server);
    const noKey = toBarkView({ server, deviceKey: '' }, cfg);
    assert.equal(noKey.configured, false, server);
    assert.equal(noKey.ready, false, server);
  }
});

test('parseBarkPatch: subsets, trimming, clearing with ""', () => {
  assert.deepEqual(parseBarkPatch({ server: ' https://api.day.app/ ' }), { server: 'https://api.day.app/' });
  assert.deepEqual(parseBarkPatch({ deviceKey: ` ${KEY} ` }), { deviceKey: KEY });
  assert.deepEqual(parseBarkPatch({ server: '', deviceKey: '' }), { server: '', deviceKey: '' });
  assert.deepEqual(parseBarkPatch({ deviceKey: '****St12' }), { deviceKey: '****St12' });
});

test('parseBarkPatch rejects bad input', () => {
  const bad: unknown[] = [
    null,
    [],
    {},
    { server: 5 },
    { deviceKey: null },
    { server: 'not a url' },
    { server: 'https://user:pass@bark.example' },
    { deviceKey: 'has space' },
    { deviceKey: 'a/b' },
    { deviceKey: 'k'.repeat(201) },
    { server: 'https://api.day.app', other: true },
  ];
  for (const b of bad) assert.throws(() => parseBarkPatch(b), isBadRequest, JSON.stringify(b));
});

test('applyBarkPatch keeps the real key when the masked value is echoed back', () => {
  const cur = { server: 'https://api.day.app', deviceKey: KEY };
  assert.deepEqual(applyBarkPatch(cur, { deviceKey: '****St12', server: 'https://bark.example' }), { server: 'https://bark.example', deviceKey: KEY });
  assert.deepEqual(applyBarkPatch(cur, { deviceKey: 'NewKey123' }), { server: 'https://api.day.app', deviceKey: 'NewKey123' });
  assert.deepEqual(applyBarkPatch(cur, { deviceKey: '' }), { server: 'https://api.day.app', deviceKey: '' });
  assert.deepEqual(applyBarkPatch(cur, { server: '' }), { server: '', deviceKey: KEY });
});

test('applyBarkPatch refuses a masked value that does not match the saved key', () => {
  assert.throws(() => applyBarkPatch({ server: '', deviceKey: KEY }, { deviceKey: '****zzzz' }), isBadRequest);
  assert.throws(() => applyBarkPatch({ server: '', deviceKey: '' }, { deviceKey: '****' }), isBadRequest);
});
