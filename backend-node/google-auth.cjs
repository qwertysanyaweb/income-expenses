const { OAuth2Client } = require('google-auth-library');
const { randomBytes, createHash } = require('node:crypto');

const nonceFormat = /^[A-Za-z0-9_-]{43}$/;
const hashNonce = nonce => createHash('sha256').update(nonce).digest('hex');

function googleIdentity(clientId, fail) {
  const verifier = clientId ? new OAuth2Client(clientId) : null;

  async function challenge(run) {
    if (!verifier) return { enabled: false };
    const nonce = randomBytes(32).toString('base64url');
    await run('DELETE FROM google_signin_challenges WHERE expires_at <= UTC_TIMESTAMP()');
    await run('INSERT INTO google_signin_challenges VALUES (?, UTC_TIMESTAMP() + INTERVAL 10 MINUTE)', [hashNonce(nonce)]);
    return { enabled: true, clientId, nonce };
  }

  async function verify(credential) {
    if (!verifier) fail(503, 'Google sign-in is unavailable');
    if (typeof credential !== 'string' || credential.length > 6000) fail(400, 'Invalid Google credential');
    let identity;
    try {
      const ticket = await verifier.verifyIdToken({ idToken: credential, audience: clientId });
      identity = ticket.getPayload();
    } catch {
      fail(401, 'Invalid Google credential');
    }
    if (identity?.email_verified !== true || typeof identity.sub !== 'string' || !identity.sub || identity.sub.length > 255 ||
        typeof identity.email !== 'string' || identity.email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity.email) || !nonceFormat.test(identity.nonce || '')) {
      fail(401, 'Invalid Google credential');
    }
    // Google is authoritative only for Gmail and managed Workspace identities.
    if (!identity.email.toLowerCase().endsWith('@gmail.com') && !identity.hd) {
      fail(403, 'Google account email is not authoritative');
    }
    return { subject: identity.sub, email: identity.email.toLowerCase(), name: (identity.name || '').slice(0, 160) || null,
      nonceHash: hashNonce(identity.nonce) };
  }

  async function consume(run, identity) {
    const result = await run('DELETE FROM google_signin_challenges WHERE nonce_hash = ? AND expires_at > UTC_TIMESTAMP()',
      [identity.nonceHash]);
    if (result.affectedRows !== 1) fail(401, 'Google sign-in expired');
  }

  return { challenge, verify, consume };
}

module.exports = { googleIdentity };
