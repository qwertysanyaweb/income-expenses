const { randomUUID } = require('node:crypto');
const { query, transaction } = require('./db.cjs');
const { fail } = require('./auth.cjs');

function text(value, max, optional = false) {
  if (optional && value == null) return null;
  if (typeof value !== 'string' || value.trim().length > max || (!optional && !value.trim())) {
    fail(400, 'Invalid text');
  }
  return value.trim() || null;
}

function id(value, optional = false) {
  if (optional && value == null) return null;
  if (typeof value !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) {
    fail(400, 'Invalid identifier');
  }
  return value.toLowerCase();
}

function date(value, optional = false) {
  if (optional && value == null) return null;
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value)) fail(400, 'Invalid date');
  const parsed = new Date(value + 'T00:00:00Z');
  if (isNaN(parsed) || parsed.toISOString().slice(0, 10) !== value) fail(400, 'Invalid date');
  return value;
}

function pick(value, options) {
  if (!options.includes(value)) fail(400, 'Invalid option');
  return value;
}

function currency(value) {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) fail(400, 'Invalid currency');
  return value;
}

function decimal(value, scale = 2, digits = 16) {
  if (!['number', 'string'].includes(typeof value) ||
      !new RegExp('^-?\\d{1,' + digits + '}(?:\\.\\d{1,' + scale + '})?$').test(String(value))) {
    fail(400, 'Invalid decimal');
  }
  return String(value);
}

function cents(value) {
  const [whole, fraction = ''] = String(value).split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0')) * (whole.startsWith('-') ? -1n : 1n);
}

function positive(value) {
  const amount = decimal(value);
  if (cents(amount) <= 0n) fail(400, 'Amount must be positive');
  return amount;
}

function json(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => {
    const property = key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
    if (['balance', 'amount', 'initialBalance', 'principal', 'currentPrincipal', 'annualRate', 'fee', 'feePercent'].includes(property)) {
      value = Number(value);
    }
    if (['frozen', 'excludeFromTotals', 'fundedFromCard', 'hasImage'].includes(property)) value = Boolean(value);
    if (property === 'createdAt') value = value.replace(' ', 'T') + 'Z';
    return [property, value];
  }));
}

async function one(run, sql, params) {
  const [row] = await run(sql, params);
  if (!row) fail(404, 'Not found');
  return row;
}

function write(owner, work) {
  return transaction(async run => {
    await one(run, 'SELECT id FROM users WHERE id = ? FOR UPDATE', [owner]);
    return work(run);
  });
}

async function page(request, table, columns, sort, defaults, filters = {}, run = query) {
  const options = request.query;
  const index = Number(options.page ?? 0);
  const size = Number(options.size ?? 20);
  if (!Number.isSafeInteger(index) || index < 0 || index > 1000000 ||
      !Number.isInteger(size) || size < 1 || size > 100) fail(400, 'Invalid page or size');
  const order = options.sort ?? defaults[0];
  if (!Object.hasOwn(sort, order)) fail(400, 'Invalid sort');
  const direction = pick(options.direction ?? defaults[1], ['asc', 'desc']);
  const clauses = ['user_id = ?'];
  const params = [request.owner];
  for (const [key, [condition, transform]] of Object.entries(filters)) {
    if (options[key] == null || options[key] === '') continue;
    if (typeof options[key] !== 'string') fail(400, 'Invalid filter');
    clauses.push(condition);
    params.push(transform ? transform(options[key]) : options[key]);
  }
  const from = ' FROM ' + table + ' WHERE ' + clauses.join(' AND ');
  const [count] = await run('SELECT COUNT(*) AS total' + from, params);
  const orderBy = [sort[order]].flat().concat('id').map(column => column + ' ' + direction).join(', ');
  const rows = await run('SELECT ' + columns + from + ' ORDER BY ' + orderBy +
    ' LIMIT ? OFFSET ?', [...params, size, index * size]);
  return { items: rows.map(json), page: index, size, totalElements: Number(count.total) };
}

async function activeCard(run, owner, card, code) {
  const [result] = await run(
    'SELECT name, balance, frozen FROM card_balances WHERE id = ? AND user_id = ? AND currency = ?',
    [card, owner, code]
  );
  if (!result) fail(400, 'Invalid card or card currency');
  if (result.frozen) fail(400, 'Card is frozen');
  return result;
}

async function category(run, owner, kind, name) {
  await run(`INSERT INTO categories (id, user_id, kind, name) VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE id = id`, [randomUUID(), owner, kind, name]);
  const result = await one(run,
    'SELECT id FROM categories WHERE user_id = ? AND kind = ? AND normalized_name = LOWER(?)', [owner, kind, name]);
  return result.id;
}

async function linkedEntry(run, owner, input) {
  const key = randomUUID();
  const categoryId = await category(run, owner, input.kind, input.categoryName);
  await run(`INSERT INTO entries (id, user_id, kind, category_id, card_id, amount, currency,
             occurred_on, description, transfer_id, exclude_from_totals) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [key, owner, input.kind, categoryId, input.cardId, input.amount, input.currency, input.occurredOn,
    input.description, input.transferId ?? null, input.excludeFromTotals ?? false]);
  return key;
}

module.exports = { text, id, date, pick, currency, decimal, cents, positive,
  json, one, write, page, activeCard, linkedEntry };
