import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handshakeAddress } from '../src/notifications/realtime.js';

const request = (remoteAddress, forwarded) => ({
  socket: { remoteAddress },
  headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
});

test('realtime handshake limit ignores forwarded headers unless a loopback proxy is trusted', () => {
  assert.equal(handshakeAddress(request('127.0.0.1', '203.0.113.7'), 'none'), '127.0.0.1');
  assert.equal(handshakeAddress(request('198.51.100.4', '203.0.113.7'), 'loopback'), '198.51.100.4');
});

test('realtime handshake limit uses the visitor address the same-host proxy forwarded', () => {
  // Cloudflare appends the real visitor; cloudflared and Caddy add loopback hops after it.
  assert.equal(handshakeAddress(request('127.0.0.1', '203.0.113.7, 127.0.0.1'), 'loopback'), '203.0.113.7');
  assert.equal(handshakeAddress(request('::ffff:127.0.0.1', '203.0.113.7'), 'loopback'), '203.0.113.7');
  assert.equal(handshakeAddress(request('::1', '2001:db8::5, ::1'), 'loopback'), '2001:db8::5');
});

test('a spoofed forwarded entry cannot replace the address the proxy appended', () => {
  assert.equal(handshakeAddress(request('127.0.0.1', '10.0.0.1, 203.0.113.7, 127.0.0.1'), 'loopback'), '203.0.113.7');
  assert.equal(handshakeAddress(request('127.0.0.1', '127.0.0.1, 127.0.0.1'), 'loopback'), '127.0.0.1');
  assert.equal(handshakeAddress(request('127.0.0.1'), 'loopback'), '127.0.0.1');
});
