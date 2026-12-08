const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const { RateLimiterMemory } = require('rate-limiter-flexible');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { query, transaction } = require('./db.cjs');
const { googleIdentity } = require('./google-auth.cjs');

const issuer = 'saldo';
const accessSeconds = 900;
const refreshSeconds = 30 * 86400;
const tokenFormat = /^[\w-]{43}$/;
const token = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64');
const fallbackHash = bcrypt.hashSync(randomUUID(), 10);
const googleOnly = '!google';
const escapeHtml = value => value.replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function credentials(body) {
  const { email, password } = body || {};
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
    fail(400, 'Invalid email or password');
  }
  return [email.toLowerCase(), password];
}

function refreshHash(request) {
  const value = request.body?.refreshToken;
  if (typeof value !== 'string' || !tokenFormat.test(value)) fail(400, 'Invalid refresh token');
  return digest(value);
}

function publicUser(account) {
  return { id: account.id, email: account.email, fullName: account.full_name, passwordRequired: account.password_hash !== googleOnly };
}

function authentication(secret) {
  return (request, _response, next) => {
    const bearer = /^Bearer (\S+)$/i.exec(request.get('Authorization') || '');
    try {
      if (!bearer) fail(401, 'Unauthorized');
      const claims = jwt.verify(bearer[1], secret, { algorithms: ['HS256'], issuer });
      if (typeof claims !== 'object' || !claims.sub || !claims.exp) fail(401, 'Unauthorized');
      request.owner = claims.sub;
    } catch {
      return next(Object.assign(new Error('Unauthorized'), { status: 401 }));
    }
    next();
  };
}

function authRoutes(secret) {
  const router = express.Router();
  const port = Number(process.env.SMTP_PORT || 587);
  const smtp = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    disableFileAccess: true,
    disableUrlAccess: true,
    requireTLS: port !== 465 && process.env.SMTP_ALLOW_PLAINTEXT !== '1',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
    connectionTimeout: 10000,
    socketTimeout: 15000
  });
  const layout = readFileSync(join(__dirname, '../backend/src/main/resources/email-layout.html'), 'utf8');
  const limiter = new RateLimiterMemory({ points: 15, duration: 60 });
  const google = googleIdentity(process.env.GOOGLE_CLIENT_ID, fail);

  router.use(async (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    if (request.method === 'POST') {
      try { await limiter.consume(request.ip + request.path); }
      catch { fail(429, 'Too many requests'); }
    }
    next();
  });

  async function sendVerification(run, account) {
    const [recent] = await run(
      'SELECT user_id FROM email_verifications WHERE user_id = ? AND sent_at > UTC_TIMESTAMP() - INTERVAL 1 MINUTE',
      [account.id]
    );
    if (recent) fail(429, 'Wait one minute before requesting another email');
    const value = token();
    await run('DELETE FROM email_verifications WHERE user_id = ?', [account.id]);
    await run(`INSERT INTO email_verifications (user_id, token_hash, sent_at, expires_at)
               VALUES (?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP() + INTERVAL 1 DAY)`, [account.id, digest(value)]);
    const link = new URL('/api/auth/verify-email', process.env.PUBLIC_URL);
    link.searchParams.set('token', value);
    const subject = 'Подтверждение e-mail';
    const message = 'Здравствуйте, ' + account.full_name + '! Подтвердите адрес, чтобы войти в Saldo.';
    const parts = [subject, subject, message, link.href, 'Подтвердить e-mail', 'Ссылка действует 24 часа.', link.href, link.href];
    const html = layout.replace(/%%|%s/g, placeholder => placeholder === '%%' ? '%' : escapeHtml(parts.shift()));
    try {
      await smtp.sendMail({
        from: process.env.SMTP_FROM, to: { name: '', address: account.email },
        subject, html, text: message + '\n' + link.href
      });
    } catch (error) {
      console.error('SMTP failed', error.code);
      fail(503, 'Verification email could not be sent');
    }
  }

  async function authenticate(run, body, lock = false) {
    const [email, password] = credentials(body);
    const [account] = await run('SELECT * FROM users WHERE email = ?' + (lock ? ' FOR UPDATE' : ''), [email]);
    // Spring Security's delegating encoder prefixes existing bcrypt hashes with {bcrypt}.
    const hash = account?.password_hash.replace(/^\{bcrypt\}/, '') || fallbackHash;
    if (!await bcrypt.compare(password, hash) || !account) fail(401, 'Unauthorized');
    return account;
  }

  async function issue(run, account) {
    const refreshToken = token();
    await run(`INSERT INTO refresh_tokens (token_hash, user_id, expires_at)
               VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL 30 DAY)`, [digest(refreshToken), account.id]);
    const accessToken = jwt.sign({}, secret, {
      algorithm: 'HS256', issuer, subject: account.id, jwtid: randomUUID(), expiresIn: accessSeconds
    });
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: accessSeconds,
      refreshExpiresIn: refreshSeconds, user: publicUser(account) };
  }

  router.post('/register', async (request, response) => {
    const [email, password] = credentials(request.body);
    const name = typeof request.body.fullName === 'string' ? request.body.fullName.trim() : '';
    if (!name || name.length > 160) fail(400, 'Invalid full name');
    const account = { id: randomUUID(), email, full_name: name };
    const hash = await bcrypt.hash(password, 10);
    await transaction(async run => {
      await run('INSERT INTO users (id, email, full_name, password_hash) VALUES (?, ?, ?, ?)',
        [account.id, email, name, hash]);
      await sendVerification(run, account);
    });
    response.status(201).json({ email, verificationRequired: true });
  });

  router.post('/resend-verification', async (request, response) => {
    await transaction(async run => {
      const account = await authenticate(run, request.body, true);
      if (!account.email_verified_at) await sendVerification(run, account);
    });
    response.sendStatus(204);
  });

  function verificationPage(response, status, title, content) {
    response.set('Referrer-Policy', 'no-referrer')
      .set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
      .status(status).type('html').send(`<!doctype html><html lang="ru"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Saldo</title>
        <style>body{background:#eef4f1;color:#16372c;font:16px system-ui}
        main{max-width:32rem;margin:3rem auto;padding:2rem;background:white;border-radius:1rem}
        button{background:#075b42;color:white;padding:.7rem 1rem;border:0;border-radius:.5rem}</style>
        <main><strong>Saldo</strong><h1>${title}</h1>${content}</main></html>`);
  }

  function invalidLink(response) {
    verificationPage(response, 400, 'Ссылка недействительна', '<p>При необходимости запросите новое письмо.</p>');
  }

  router.get('/verify-email', (request, response) => {
    const value = request.query.token;
    if (typeof value !== 'string' || !tokenFormat.test(value)) return invalidLink(response);
    verificationPage(response, 200, 'Подтверждение e-mail', `<form method="post" action="verify-email">
      <input type="hidden" name="token" value="${value}"><button>Подтвердить e-mail</button></form>`);
  });

  router.post('/verify-email', express.urlencoded({ extended: false, limit: '1kb' }), async (request, response) => {
    const value = request.body?.token;
    if (typeof value !== 'string' || !tokenFormat.test(value)) return invalidLink(response);
    const hash = digest(value);
    const verified = await transaction(async run => {
      const [verification] = await run('SELECT user_id FROM email_verifications WHERE token_hash = ?', [hash]);
      if (!verification) return false;
      await run('SELECT id FROM users WHERE id = ? FOR UPDATE', [verification.user_id]);
      const result = await run('DELETE FROM email_verifications WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP()', [hash]);
      if (!result.affectedRows) return false;
      await run('UPDATE users SET email_verified_at = UTC_TIMESTAMP() WHERE id = ?', [verification.user_id]);
      return true;
    });
    if (!verified) return invalidLink(response);
    verificationPage(response, 200, 'E-mail подтверждён', '<p>Теперь можно войти в Saldo.</p>');
  });

  router.post('/login', async (request, response) => {
    const account = await authenticate(query, request.body);
    if (!account.email_verified_at) fail(403, 'Email is not verified');
    response.json(await issue(query, account));
  });

  router.post('/google/challenge', async (_request, response) => {
    response.json(await google.challenge(query));
  });

  router.post('/google', async (request, response) => {
    const identity = await google.verify(request.body?.credential);
    const result = await transaction(async run => {
      await google.consume(run, identity);
      const [linked] = await run(`SELECT u.* FROM users u JOIN google_accounts g ON g.user_id = u.id
                                WHERE g.google_subject = ? FOR UPDATE`, [identity.subject]);
      if (linked) return issue(run, linked);

      const [account] = await run('SELECT * FROM users WHERE email = ? FOR UPDATE', [identity.email]);
      if (account) {
        const password = request.body?.password;
        if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 72) {
          fail(409, 'Enter your Saldo password to link Google');
        }
        const hash = account.password_hash.replace(/^\{bcrypt\}/, '');
        if (hash === googleOnly || !await bcrypt.compare(password, hash)) fail(403, 'Incorrect password');
        if (!account.email_verified_at) {
          // An account with a verified Google identity and the existing password can be activated.
          await run('UPDATE users SET email_verified_at = UTC_TIMESTAMP() WHERE id = ?', [account.id]);
          await run('DELETE FROM email_verifications WHERE user_id = ?', [account.id]);
        }
      }
      const user = account || { id: randomUUID(), email: identity.email, full_name: identity.name, password_hash: googleOnly };
      if (!account) {
        await run(`INSERT INTO users (id, email, full_name, password_hash, email_verified_at)
                   VALUES (?, ?, ?, ?, UTC_TIMESTAMP())`, [user.id, user.email, user.full_name, user.password_hash]);
      }
      await run('INSERT INTO google_accounts (user_id, google_subject) VALUES (?, ?)', [user.id, identity.subject]);
      return issue(run, user);
    });
    response.json(result);
  });

  router.post('/refresh', async (request, response) => {
    const hash = refreshHash(request);
    const result = await transaction(async run => {
      const [session] = await run(
        'SELECT user_id FROM refresh_tokens WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP() FOR UPDATE', [hash]
      );
      if (!session) fail(401, 'Unauthorized');
      const [account] = await run('SELECT * FROM users WHERE id = ? AND email_verified_at IS NOT NULL', [session.user_id]);
      if (!account) fail(401, 'Unauthorized');
      await run('DELETE FROM refresh_tokens WHERE token_hash = ?', [hash]);
      return issue(run, account);
    });
    response.json(result);
  });

  router.post('/logout', async (request, response) => {
    await query('DELETE FROM refresh_tokens WHERE token_hash = ?', [refreshHash(request)]);
    response.sendStatus(204);
  });

  router.post('/delete-account', authentication(secret), async (request, response) => {
    const password = request.body?.password;
    const identity = request.body?.credential ? await google.verify(request.body.credential) : null;
    if (!identity && (typeof password !== 'string' || !password || Buffer.byteLength(password) > 72)) {
      fail(400, 'Invalid password');
    }
    await transaction(async run => {
      const [account] = await run('SELECT password_hash FROM users WHERE id = ? FOR UPDATE', [request.owner]);
      if (identity) {
        await google.consume(run, identity);
        const [linked] = await run('SELECT user_id FROM google_accounts WHERE google_subject = ? AND user_id = ?',
          [identity.subject, request.owner]);
        if (!linked || !account) fail(403, 'Google account does not match');
      } else {
        const hash = account?.password_hash.replace(/^\{bcrypt\}/, '') || fallbackHash;
        if (!await bcrypt.compare(password, hash) || !account) fail(403, 'Incorrect password');
      }

      // MariaDB checks foreign keys immediately. Remove deposits before their linked ledger entries.
      await run('DELETE FROM deposits WHERE user_id = ?', [request.owner]);
      await run('DELETE FROM users WHERE id = ?', [request.owner]);
    });
    response.sendStatus(204);
  });

  router.get('/me', authentication(secret), async (request, response) => {
    const [account] = await query('SELECT * FROM users WHERE id = ? AND email_verified_at IS NOT NULL', [request.owner]);
    if (!account) fail(401, 'Unauthorized');
    response.json(publicUser(account));
  });
  return router;
}

module.exports = { authRoutes, authentication, fail };
