const { Router } = require('express');
const { fail } = require('./auth.cjs');
const { text, id, date, pick, currency, decimal, cents, positive, json, write, page, activeCard, linkedEntry } = require('./ledger.cjs');

const kinds = ['INTERNAL', 'OUTGOING', 'INCOMING'];
const columns = 'id, kind, from_card_id, to_card_id, from_card_name, to_card_name, counterparty, amount, fee_percent, fee, currency, occurred_on';

function transferRoutes() {
  const router = Router();
  router.get('/transfers', async (request, response) => {
    response.json(await page(request, 'transfers', columns, { occurredOn: 'occurred_on', amount: 'amount', fee: 'fee' },
      ['occurredOn', 'desc'], { kind: ['kind = ?', value => pick(value, kinds)], currency: ['currency = ?', currency] }));
  });

  router.post('/transfers', async (request, response) => {
    const body = request.body || {};
    const owner = request.owner;
    const key = id(body.id);
    const kind = pick(body.kind, kinds);
    const from = id(body.fromCardId, true);
    const to = id(body.toCardId, true);
    const party = text(body.counterparty, 100, true);
    const internal = kind === 'INTERNAL';
    if (internal ? (!from || !to || from === to || party) : (!party || (kind === 'INCOMING' ? from || !to : !from || to))) {
      fail(400, 'Choose valid transfer participants');
    }
    const currencyCode = currency(body.currency);
    const amount = positive(body.amount);
    const occurredOn = date(body.occurredOn);
    const percent = decimal(body.feePercent, 4, 3);
    if (Number(percent) < 0 || Number(percent) > 100) fail(400, 'Invalid fee');
    const [whole, fraction = ''] = percent.split('.');
    const rate = BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, '0'));
    const feeCents = (cents(amount) * rate + 500000n) / 1000000n;
    const fee = (feeCents / 100n) + '.' + (feeCents % 100n).toString().padStart(2, '0');
    const created = await write(owner, async run => {
      const [existing] = await run('SELECT ' + columns + ' FROM transfers WHERE user_id = ? AND id = ?', [owner, key]);
      if (existing) {
        if (existing.kind !== kind || existing.from_card_id !== from || existing.to_card_id !== to ||
            existing.counterparty !== party || cents(existing.amount) !== cents(amount) ||
            Number(existing.fee_percent) !== Number(percent) || existing.currency !== currencyCode ||
            existing.occurred_on !== occurredOn) fail(409, 'Transfer identifier already used');
        return existing;
      }
      const source = from ? await activeCard(run, owner, from, currencyCode) : null;
      const target = to ? await activeCard(run, owner, to, currencyCode) : null;
      if (source && cents(source.balance) < cents(amount) + feeCents) fail(400, 'Insufficient card balance');
      const row = {
        id: key, kind, from_card_id: from, to_card_id: to, from_card_name: source?.name ?? null,
        to_card_name: target?.name ?? null, counterparty: party, amount, fee_percent: percent, fee,
        currency: currencyCode, occurred_on: occurredOn
      };
      await run(`INSERT INTO transfers (user_id, ${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [owner, ...Object.values(row)]);
      const base = { amount, currency: currencyCode, occurredOn, categoryName: 'P2P', transferId: key,
        description: internal ? 'Перевод между своими картами' : 'Перевод · ' + party, excludeFromTotals: internal };
      if (source) await linkedEntry(run, owner, { ...base, kind: 'EXPENSE', cardId: from });
      if (target) await linkedEntry(run, owner, { ...base, kind: 'INCOME', cardId: to });
      if (feeCents) await linkedEntry(run, owner, { ...base, kind: 'EXPENSE', cardId: from || to, amount: fee,
        description: 'Комиссия за перевод', excludeFromTotals: false });
      return row;
    });
    response.status(201).json(json(created));
  });

  router.delete('/transfers/:id', async (request, response) => {
    const result = await write(request.owner, run =>
      run('DELETE FROM transfers WHERE user_id = ? AND id = ?', [request.owner, id(request.params.id)]));
    if (!result.affectedRows) fail(404, 'Not found');
    response.sendStatus(204);
  });
  return router;
}

module.exports = { transferRoutes };
