const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const origin = process.env.PUBLIC_URL;
const inboxUrl = process.env.MAILPIT_URL;
if (!origin || !inboxUrl) throw new Error('PUBLIC_URL and MAILPIT_URL are required for the smoke test');
const email = 'saldo-' + randomUUID() + '@example.test';
const password = 'Test-Saldo-123';
let access;

async function call(path, method = 'GET', body, expected = 200) {
  const headers = access ? { Authorization: 'Bearer ' + access } : {};
  const form = body instanceof URLSearchParams || body instanceof FormData;
  if (body !== undefined && !form) headers['Content-Type'] = 'application/json';
  const response = await fetch(origin + '/api' + path, {
    method, headers, body: form ? body : JSON.stringify(body)
  });
  const content = await response.text();
  assert.equal(response.status, expected, path);
  return response.headers.get('content-type')?.includes('json') ? JSON.parse(content) : content;
}

async function check() {
  await call('/health');
  assert.deepEqual(await call('/auth/google/challenge', 'POST', {}), { enabled: false });
  const fullName = 'Тестовый пользователь';
  await call('/auth/register', 'POST', { email, password, fullName }, 201);
  await call('/auth/login', 'POST', { email, password }, 403);
  const inbox = await (await fetch(inboxUrl + '/api/v1/search?query=' + encodeURIComponent('to:' + email))).json();
  const message = await (await fetch(inboxUrl + '/api/v1/message/' + inbox.messages[0].ID)).json();
  const token = message.Text.match(/token=([\w-]+)/)[1];
  await call('/auth/verify-email?token=' + token);
  const form = new URLSearchParams({ token });
  await call('/auth/verify-email', 'POST', form);
  await call('/auth/verify-email', 'POST', form, 400);
  const login = await call('/auth/login', 'POST', { email, password });
  const { db, query } = require('./db.cjs');
  try {
    await query("UPDATE users SET password_hash = CONCAT('{bcrypt}', password_hash) WHERE email = ?", [email]);
  } finally {
    await db.end();
  }
  const migratedLogin = await call('/auth/login', 'POST', { email, password });
  assert.equal(migratedLogin.user.id, login.user.id);
  const session = await call('/auth/refresh', 'POST', { refreshToken: login.refreshToken });
  await call('/auth/refresh', 'POST', { refreshToken: login.refreshToken }, 401);
  access = session.accessToken;
  assert.equal((await call('/auth/me')).email, email);
  assert.equal((await call('/auth/me')).fullName, fullName);

  const first = await call('/cards', 'POST', { name: 'Card A', currency: 'UZS', initialBalance: 2000 }, 201);
  const second = await call('/cards', 'POST', { name: 'Card B', currency: 'UZS', initialBalance: 0 }, 201);
  const month = '2025-11';
  const transfer = await call('/transfers', 'POST', { id: randomUUID(), kind: 'INTERNAL', fromCardId: first.id,
    toCardId: second.id, currency: 'UZS', amount: 500, feePercent: 2, occurredOn: month + '-01' }, 201);
  assert.equal((await call('/cards/' + first.id)).balance, 1490);
  assert.equal((await call('/cards/' + second.id)).balance, 500);
  await call('/transfers/' + transfer.id, 'DELETE', undefined, 204);
  assert.equal((await call('/cards/' + first.id)).balance, 2000);

  const deposit = await call('/deposits', 'POST', { name: 'Savings', currency: 'UZS', kind: 'REPLENISHABLE',
    principal: 1000, annualRate: 20, startsOn: month + '-01', indefinite: true, cardId: first.id }, 201);
  const path = '/deposits/' + deposit.id;
  const topUp = { cardId: first.id, occurredOn: month + '-15' };
  await call(path + '/top-ups', 'POST', { ...topUp, amount: 1001 }, 400);
  await call(path + '/top-ups', 'POST', { ...topUp, amount: 200 }, 201);
  await call(path + '/movements', 'POST', { kind: 'WITHDRAWAL', amount: 100, cardId: first.id, occurredOn: month + '-20' }, 201);
  await call(path + '/movements', 'POST', { kind: 'INTEREST', amount: 20, cardId: first.id, occurredOn: month + '-28' }, 201);
  assert.deepEqual(await call(path + '/balance?asOf=' + month + '-29'), { principal: 1100, interestPaid: 20 });
  const listed = await call('/deposits?sort=currentPrincipal');
  assert.equal(listed.items[0].principal, 1000);
  assert.equal(listed.items[0].currentPrincipal, 1100);
  const [monthly] = await call(path + '/monthly?through=' + month + '-29');
  assert.equal(monthly.principalChange, 100);
  assert.equal(monthly.interestPaid, 20);
  assert.equal(monthly.interest, 17.59);
  assert.equal((await call('/cards/' + first.id)).balance, 920);
  assert.equal((await call('/entries?size=100')).totalElements, 4);
  const entry = await call('/entries', 'POST', { kind: 'INCOME', cardId: first.id, amount: 100,
    currency: 'UZS', occurredOn: month + '-30' }, 201);
  const newerEntry = await call('/entries', 'POST', { kind: 'INCOME', amount: 25,
    currency: 'UZS', occurredOn: month + '-30' }, 201);
  assert.deepEqual((await call('/entries?size=2')).items.map(item => item.id), [newerEntry.id, entry.id]);
  assert.equal((await call('/cards/' + first.id)).balance, 1020);
  await call('/entries/' + newerEntry.id, 'DELETE', undefined, 204);
  await call('/entries/' + entry.id, 'DELETE', undefined, 204);
  assert.equal((await call('/cards/' + first.id)).balance, 920);
  await call('/cards/' + first.id + '/status', 'PUT', { frozen: true }, 204);
  await call(path + '/top-ups', 'POST', { ...topUp, amount: 1 }, 400);
  await call('/cards/' + first.id + '/status', 'PUT', { frozen: false }, 204);

  const name = 'Продукты 🛒';
  const category = await call('/categories', 'POST', { kind: 'EXPENSE', name }, 201);
  assert.equal(category.name, name);
  assert.equal((await call('/categories/' + category.id)).name, name);
  const png = new (require('pngjs').PNG)({ width: 1, height: 1 });
  const file = new FormData();
  file.append('file', new Blob([require('pngjs').PNG.sync.write(png)], { type: 'image/png' }), 'image.png');
  await call('/categories/' + category.id + '/image', 'PUT', file, 204);
  assert.equal((await call('/categories/' + category.id)).hasImage, true);
  await call('/categories/' + category.id + '/image', 'DELETE', undefined, 204);
  await call('/auth/delete-account', 'POST', { password: 'incorrect password' }, 403);
  assert.equal((await call('/auth/me')).email, email);
  await call('/auth/delete-account', 'POST', { password }, 204);
  await call('/auth/me', 'GET', undefined, 401);
  await call('/auth/login', 'POST', { email, password }, 401);
  await call('/auth/refresh', 'POST', { refreshToken: migratedLogin.refreshToken }, 401);
  await call('/auth/logout', 'POST', { refreshToken: session.refreshToken }, 204);
  console.log('Passed smoke test: email, JWT, card balances, transfers, deposit accrual, images');
}

check().catch(error => { console.error(error); process.exitCode = 1; });
