import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceTypeFromHeaders } from '../server/device-type.mjs';

test('device labels use browser hints without storing user agents', () => {
  assert.equal(deviceTypeFromHeaders({ 'sec-ch-ua-mobile': '?1' }), 'mobile');
  assert.equal(deviceTypeFromHeaders({ 'sec-ch-ua-mobile': '?0', 'user-agent': 'Mozilla Android Tablet' }), 'mobile');
  assert.equal(deviceTypeFromHeaders({ 'user-agent': 'Mozilla iPhone' }), 'mobile');
  assert.equal(deviceTypeFromHeaders({ 'user-agent': 'Mozilla Windows NT 10.0' }), 'desktop');
  assert.equal(deviceTypeFromHeaders({ 'user-agent': 'node' }), 'unknown');
});
