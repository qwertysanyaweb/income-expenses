const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync } = require('node:crypto');
const { OAuth2Client } = require('google-auth-library');
const jwt = require('jsonwebtoken');
const { googleIdentity } = require('./google-auth.cjs');

test('verifies the Google identity and makes each challenge single use', async t => {
  const audience = 'test.apps.googleusercontent.com';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  t.mock.method(OAuth2Client.prototype, 'getFederatedSignonCertsAsync', async () => ({
    certs: { fixture: publicKey.export({ format: 'pem', type: 'spki' }) }
  }));
  const identity = googleIdentity(audience, (status, message) => {
    throw Object.assign(new Error(message), { status });
  });
  const challenges = new Set();
  const run = async (sql, [hash] = []) => {
    if (sql.startsWith('INSERT')) challenges.add(hash);
    if (sql.includes('nonce_hash = ?')) return { affectedRows: Number(challenges.delete(hash)) };
    return { affectedRows: 0 };
  };
  const { nonce } = await identity.challenge(run);
  const payload = { sub: 'google-user-123', email: 'Owner@gmail.com', email_verified: true, nonce };
  function credential(claims = {}, target = audience) {
    return jwt.sign({ ...payload, ...claims }, privateKey, {
      algorithm: 'RS256', keyid: 'fixture', issuer: 'https://accounts.google.com', audience: target, expiresIn: '10m'
    });
  }
  const verified = await identity.verify(credential());
  assert.equal(verified.subject, 'google-user-123');
  assert.equal(verified.email, 'owner@gmail.com');
  assert.equal(verified.nonceHash, createHash('sha256').update(nonce).digest('hex'));
  await identity.consume(run, verified);
  await assert.rejects(identity.consume(run, verified), { status: 401 });
  await assert.rejects(identity.verify(credential({}, 'other-client')), { status: 401 });
  await assert.rejects(identity.verify(credential({ email_verified: false })), { status: 401 });
  await assert.rejects(identity.verify(credential({ email: 'owner@example.test' })), { status: 403 });
  assert.equal((await identity.verify(credential({ email: 'owner@example.test', hd: 'example.test' }))).email,
    'owner@example.test');
});
