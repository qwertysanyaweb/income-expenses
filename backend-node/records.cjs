const { Router } = require('express');
const { randomUUID } = require('node:crypto');
const multer = require('multer');
const { PNG } = require('pngjs');
const jpeg = require('jpeg-js');
const { query } = require('./db.cjs');
const { fail } = require('./auth.cjs');
const { text, id, date, pick, currency, decimal, cents, positive, json, one, write, page, activeCard } = require('./ledger.cjs');

const kinds = ['INCOME', 'EXPENSE'];
const cardFields = 'id, name, currency, initial_balance, balance, expires_on, frozen';
const entryFields = 'id, kind, category_id, card_id, amount, currency, occurred_on, description, transfer_id, exclude_from_totals';
const categoryFields = 'id, kind, name, image IS NOT NULL AS has_image';
const adjustmentFields = 'id, amount, note, created_at';
const upload = multer({ limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0 } });
const boolean = value => pick(value, ['true', 'false']) === 'true' ? 1 : 0;
const ranges = {
  from: ['occurred_on >= ?', date], to: ['occurred_on <= ?', date],
  minAmount: ['amount >= ?', decimal], maxAmount: ['amount <= ?', decimal]
};

function recordRoutes() {
  const router = Router();
  function lookup(run, table, fields, request, key = id(request.params.id)) {
    return one(run, 'SELECT ' + fields + ' FROM ' + table + ' WHERE user_id = ? AND id = ?', [request.owner, key]);
  }

  router.get('/cards', async (request, response) => {
    response.json(await page(request, 'card_balances', cardFields,
      { name: 'LOWER(name)', currency: 'currency', balance: 'balance', expiresOn: 'expires_on' },
      ['name', 'asc'], { currency: ['currency = ?', currency], frozen: ['frozen = ?', boolean] }));
  });
  router.get('/cards/:id', async (request, response) => {
    response.json(json(await lookup(query, 'card_balances', cardFields, request)));
  });
  router.post('/cards', async (request, response) => {
    const body = request.body || {};
    const key = randomUUID();
    await query('INSERT INTO cards (id, user_id, name, currency, initial_balance, expires_on) VALUES (?, ?, ?, ?, ?, ?)',
      [key, request.owner, text(body.name, 100), currency(body.currency), decimal(body.initialBalance), date(body.expiresOn, true)]);
    response.status(201).json(json(await lookup(query, 'card_balances', cardFields, request, key)));
  });
  for (const [endpoint, column, parse] of [
    ['expiry', 'expires_on', body => date(body.expiresOn, true)],
    ['status', 'frozen', body => pick(body.frozen, [true, false])]
  ]) {
    router.put('/cards/:id/' + endpoint, async (request, response) => {
      const key = id(request.params.id);
      const value = parse(request.body || {});
      const card = await write(request.owner, async run => {
        await lookup(run, 'cards', 'id', request, key);
        await run('UPDATE cards SET ' + column + ' = ? WHERE id = ?', [value, key]);
        return lookup(run, 'card_balances', cardFields, request, key);
      });
      response.json(json(card));
    });
  }
  router.delete('/cards/:id', async (request, response) => {
    await write(request.owner, async run => {
      await lookup(run, 'cards', 'id', request);
      await run('DELETE FROM cards WHERE id = ? AND user_id = ?', [id(request.params.id), request.owner]);
    });
    response.sendStatus(204);
  });
  router.get('/cards/:id/adjustments', async (request, response) => {
    await lookup(query, 'cards', 'id', request);
    const filters = { card: ['card_id = ?', () => id(request.params.id)] };
    const options = { owner: request.owner, query: { ...request.query, card: request.params.id } };
    response.json(await page(options,
      '(SELECT a.*, c.user_id FROM card_adjustments a JOIN cards c ON c.id = a.card_id) adjustments',
      adjustmentFields, { createdAt: 'created_at' }, ['createdAt', 'desc'], filters));
  });
  router.post('/cards/:id/adjustments', async (request, response) => {
    const body = request.body || {};
    const card = id(request.params.id);
    const key = id(body.id);
    const amount = decimal(body.amount);
    const note = text(body.note, 500, true);
    if (cents(amount) === 0n) fail(400, 'Amount must be nonzero');
    const adjustment = await write(request.owner, async run => {
      await lookup(run, 'cards', 'id', request);
      const [previous] = await run('SELECT id, card_id, amount, note, created_at FROM card_adjustments WHERE id = ?', [key]);
      if (previous) {
        if (previous.card_id !== card || cents(previous.amount) !== cents(amount) || previous.note !== note) {
          fail(409, 'Adjustment identifier already used');
        }
        delete previous.card_id;
        return previous;
      }
      await run('INSERT INTO card_adjustments (id, card_id, amount, note) VALUES (?, ?, ?, ?)', [key, card, amount, note]);
      return one(run, 'SELECT ' + adjustmentFields + ' FROM card_adjustments WHERE id = ?', [key]);
    });
    response.status(201).json(json(adjustment));
  });

  router.get('/categories', async (request, response) => {
    response.json(await page(request, 'categories', categoryFields, { name: 'LOWER(name)', kind: 'kind' }, ['name', 'asc'], {
      kind: ['kind = ?', value => pick(value, kinds)],
      name: ['LOCATE(LOWER(?), normalized_name) > 0', value => text(value, 100)]
    }));
  });
  router.get('/categories/:id', async (request, response) => {
    response.json(json(await lookup(query, 'categories', categoryFields, request)));
  });
  router.post('/categories', async (request, response) => {
    const body = request.body || {};
    const key = randomUUID();
    await query('INSERT INTO categories (id, user_id, kind, name) VALUES (?, ?, ?, ?)',
      [key, request.owner, pick(body.kind, kinds), text(body.name, 100)]);
    response.status(201).json(json(await lookup(query, 'categories', categoryFields, request, key)));
  });
  router.put('/categories/:id', async (request, response) => {
    const name = text(request.body?.name, 100);
    const category = await write(request.owner, async run => {
      await lookup(run, 'categories', 'id', request);
      await run('UPDATE categories SET name = ? WHERE user_id = ? AND id = ?', [name, request.owner, id(request.params.id)]);
      return lookup(run, 'categories', categoryFields, request);
    });
    response.json(json(category));
  });
  router.delete('/categories/:id', async (request, response) => {
    const result = await write(request.owner, run =>
      run('DELETE FROM categories WHERE user_id = ? AND id = ?', [request.owner, id(request.params.id)]));
    if (!result.affectedRows) fail(404, 'Not found');
    response.sendStatus(204);
  });
  router.put('/categories/:id/image', upload.single('file'), async (request, response) => {
    const bytes = request.file?.buffer;
    if (!bytes) fail(400, 'Image is required');
    let type;
    try {
      if (bytes.length >= 24 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
        if (bytes.readUInt32BE(16) > 2048 || bytes.readUInt32BE(20) > 2048) throw new Error('Dimensions');
        PNG.sync.read(bytes);
        type = 'image/png';
      } else if (bytes[0] === 255 && bytes[1] === 216) {
        const image = jpeg.decode(bytes, { maxResolutionInMP: 5, maxMemoryUsageInMB: 32, tolerantDecoding: false });
        if (image.width > 2048 || image.height > 2048) throw new Error('Dimensions');
        type = 'image/jpeg';
      }
    } catch {
      fail(400, 'Invalid image or image dimensions');
    }
    if (!type) fail(400, 'Only PNG and JPEG are supported');
    const result = await query('UPDATE categories SET image = ?, image_type = ? WHERE id = ? AND user_id = ?',
      [bytes, type, id(request.params.id), request.owner]);
    if (!result.affectedRows) fail(404, 'Not found');
    response.sendStatus(204);
  });
  router.get('/categories/:id/image', async (request, response) => {
    const image = await lookup(query, 'categories', 'image, image_type', request);
    if (!image.image) fail(404, 'Not found');
    response.set('Cache-Control', 'no-store').type(image.image_type).send(image.image);
  });
  router.delete('/categories/:id/image', async (request, response) => {
    const result = await query('UPDATE categories SET image = NULL, image_type = NULL WHERE id = ? AND user_id = ?',
      [id(request.params.id), request.owner]);
    if (!result.affectedRows) fail(404, 'Not found');
    response.sendStatus(204);
  });

  router.get('/entries', async (request, response) => {
    response.json(await page(request, 'entries', entryFields,
      { occurredOn: 'occurred_on', amount: 'amount', kind: 'kind', currency: 'currency', description: 'description' },
      ['occurredOn', 'desc'], {
        ...ranges, kind: ['kind = ?', value => pick(value, kinds)], categoryId: ['category_id = ?', id], cardId: ['card_id = ?', id],
        currency: ['currency = ?', currency], excludeFromTotals: ['exclude_from_totals = ?', boolean]
      }));
  });
  router.get('/entries/:id', async (request, response) => {
    response.json(json(await lookup(query, 'entries', entryFields, request)));
  });

  async function requireUnlinked(run, request) {
    const entry = await lookup(run, 'entries', 'id, transfer_id', request);
    const [linked] = await run(`SELECT opening_entry_id FROM deposits WHERE opening_entry_id = ?
      UNION ALL SELECT expense_entry_id FROM deposit_topups WHERE expense_entry_id = ?
      UNION ALL SELECT income_entry_id FROM deposit_movements WHERE income_entry_id = ?`, [entry.id, entry.id, entry.id]);
    if (entry.transfer_id || linked) fail(400, 'Change the linked transfer or deposit operation instead');
  }

  async function saveEntry(request, existing) {
    const body = request.body || {};
    const key = existing ? id(request.params.id) : randomUUID();
    const kind = pick(body.kind, kinds);
    const card = id(body.cardId, true);
    const category = id(body.categoryId, true);
    const amount = positive(body.amount);
    const code = currency(body.currency);
    const values = [kind, category, card, amount, code, date(body.occurredOn), text(body.description, 500, true)];
    return write(request.owner, async run => {
      if (existing) await requireUnlinked(run, request);
      if (card) await activeCard(run, request.owner, card, code);
      if (category) {
        const [match] = await run('SELECT id FROM categories WHERE id = ? AND user_id = ? AND kind = ?',
          [category, request.owner, kind]);
        if (!match) fail(400, 'Invalid category');
      }
      if (existing) {
        await run(`UPDATE entries SET kind = ?, category_id = ?, card_id = ?, amount = ?, currency = ?, occurred_on = ?,
                   description = ? WHERE user_id = ? AND id = ?`, [...values, request.owner, key]);
      } else {
        await run(`INSERT INTO entries (kind, category_id, card_id, amount, currency, occurred_on, description, user_id, id)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [...values, request.owner, key]);
      }
      return lookup(run, 'entries', entryFields, request, key);
    });
  }

  router.post('/entries', async (request, response) => response.status(201).json(json(await saveEntry(request, false))));
  router.put('/entries/:id', async (request, response) => response.json(json(await saveEntry(request, true))));
  router.delete('/entries/:id', async (request, response) => {
    await write(request.owner, async run => {
      await requireUnlinked(run, request);
      await run('DELETE FROM entries WHERE user_id = ? AND id = ?', [request.owner, id(request.params.id)]);
    });
    response.sendStatus(204);
  });
  return router;
}

module.exports = { recordRoutes, ranges };
