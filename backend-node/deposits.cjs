const { Router } = require('express');
const { randomUUID } = require('node:crypto');
const { query, transaction } = require('./db.cjs');
const { fail } = require('./auth.cjs');
const { text, id, date, pick, currency, decimal, cents, positive, json, one, write, page, activeCard, linkedEntry } = require('./ledger.cjs');

const kinds = ['FIXED', 'REPLENISHABLE'];
const movementKinds = ['WITHDRAWAL', 'INTEREST'];
const fields = 'id, name, kind, principal, currency, annual_rate, starts_on, ends_on, opening_entry_id IS NOT NULL AS funded_from_card';
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tashkent' }).format(new Date());
const asDate = value => new Date(value + 'T00:00:00Z');
const dateString = value => value.toISOString().slice(0, 10);
const days = (from, to) => BigInt((asDate(to) - asDate(from)) / 86400000);
const money = value => Number(value) / 100;

function addDays(start, count) {
  const value = asDate(start);
  value.setUTCDate(value.getUTCDate() + count);
  return dateString(value);
}

function addMonths(start, count) {
  const value = asDate(start);
  const original = value.getUTCDate();
  value.setUTCDate(1);
  value.setUTCMonth(value.getUTCMonth() + count);
  const last = new Date(value);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  value.setUTCDate(Math.min(last.getUTCDate(), original));
  return dateString(value);
}

function terms(body) {
  const kind = pick(body.kind, kinds);
  const start = date(body.startsOn);
  let end = date(body.endsOn, true);
  const annualRate = decimal(body.annualRate, 4, 5);
  if (Number(annualRate) < 0 || Number(annualRate) > 1000) fail(400, 'Invalid annual rate');
  if (body.indefinite === true) {
    if (kind !== 'REPLENISHABLE' || end || body.termLength != null || body.termUnit != null) fail(400, 'Invalid indefinite deposit');
  } else if (!end) {
    if (!Number.isInteger(body.termLength) || body.termLength < 1 || body.termLength > 36500) fail(400, 'Invalid deposit term');
    const mode = pick(body.termUnit, ['DAY', 'MONTH']);
    end = date(mode === 'DAY' ? addDays(start, body.termLength) : addMonths(start, body.termLength));
  } else if (body.termLength != null || body.termUnit != null) {
    fail(400, 'Provide either endsOn or a term');
  }
  if (end && end <= start) fail(400, 'Deposit end must follow the start');
  return { name: text(body.name, 100), kind, principal: positive(body.principal), currency: currency(body.currency),
    annualRate, start, end, card: id(body.cardId, true) };
}

function deposit(run, request, key = id(request.params.id)) {
  return one(run, 'SELECT ' + fields + ' FROM deposits WHERE user_id = ? AND id = ?', [request.owner, key]);
}

async function requirePrincipal(run, depositId, principal) {
  const [result] = await run(`SELECT COALESCE(MIN(running), 0) AS minimum FROM (
    SELECT SUM(SUM(amount)) OVER (ORDER BY occurred_on) AS running
    FROM deposit_principal_changes WHERE deposit_id = ? GROUP BY occurred_on
  ) history`, [depositId]);
  if (cents(principal) + cents(result.minimum) < 0n) fail(400, 'Insufficient deposit principal on the recorded date');
}

async function operationEntry(run, owner, account, cardId, amount, occurredOn, kind) {
  const card = await activeCard(run, owner, cardId, account.currency);
  const expense = kind === 'OPEN' || kind === 'TOP_UP';
  if (expense && cents(card.balance) < cents(amount)) fail(400, 'Insufficient card balance');
  const label = { OPEN: 'Открытие вклада: ', TOP_UP: 'Пополнение вклада: ',
    WITHDRAWAL: 'Снятие со вклада: ', INTEREST: 'Проценты по вкладу: ' }[kind];
  return linkedEntry(run, owner, { amount, cardId, occurredOn, currency: account.currency,
    kind: expense ? 'EXPENSE' : 'INCOME', categoryName: kind === 'INTEREST' ? 'Проценты по вкладу' : 'Вклад',
    description: label + account.name,
    excludeFromTotals: kind === 'WITHDRAWAL' });
}

function interest(account, weighted) {
  const [integer, fractional = ''] = account.annual_rate.split('.');
  const rate = BigInt(integer) * 10000n + BigInt(fractional.padEnd(4, '0'));
  const divisor = 365000000n;
  return (weighted * rate + divisor / 2n) / divisor;
}

function calculate(account, changes, from, to) {
  const length = days(from, to);
  let opening = cents(account.principal);
  let topUps = 0n;
  let withdrawals = 0n;
  let weighted = opening * length;
  for (const row of changes) {
    if (row.occurred_on >= to) break;
    const amount = cents(row.amount);
    if (row.occurred_on < from) opening += amount;
    else if (amount > 0n) topUps += amount;
    else withdrawals -= amount;
    weighted += amount * days(row.occurred_on < from ? from : row.occurred_on, to);
  }
  const closing = opening + topUps - withdrawals;
  const accrued = interest(account, weighted);
  return { from, to, days: Number(length), currency: account.currency, openingPrincipal: money(opening),
    topUps: money(topUps), withdrawals: money(withdrawals), interest: money(accrued),
    closingPrincipal: money(closing), closingBalance: money(closing + accrued),
    principalChange: money(closing - opening), movementInterestChange: money(accrued - interest(account, opening * length)) };
}

function changes(run, key) {
  return run('SELECT occurred_on, amount FROM deposit_principal_changes WHERE deposit_id = ? ORDER BY occurred_on', [key]);
}

function depositRoutes() {
  const router = Router();
  router.get('/deposits', async (request, response) => {
    const asOf = today();
    const listFields = fields + `,
      CASE WHEN starts_on > '${asOf}' THEN 0
        ELSE principal + COALESCE((
          SELECT SUM(amount) FROM deposit_principal_changes
          WHERE deposit_id = deposits.id AND occurred_on <= '${asOf}'
        ), 0)
      END AS current_principal`;
    response.json(await page(request, 'deposits', listFields, {
      name: 'LOWER(name)', kind: 'kind', startsOn: 'starts_on', endsOn: 'ends_on',
      annualRate: 'annual_rate', principal: 'principal', currentPrincipal: 'current_principal', currency: 'currency'
    }, ['startsOn', 'desc'], {
      kind: ['kind = ?', value => pick(value, kinds)], currency: ['currency = ?', currency],
      activeFrom: ["COALESCE(ends_on, '9999-12-31') > ?", date], activeTo: ['starts_on <= ?', date],
      minAnnualRate: ['annual_rate >= ?', value => decimal(value, 4)], maxAnnualRate: ['annual_rate <= ?', value => decimal(value, 4)]
    }));
  });
  router.get('/deposits/:id', async (request, response) => response.json(json(await deposit(query, request))));
  router.post('/deposits', async (request, response) => {
    const input = terms(request.body || {});
    const key = randomUUID();
    const result = await write(request.owner, async run => {
      const entry = input.card ? await operationEntry(run, request.owner, input, input.card, input.principal, input.start, 'OPEN') : null;
      await run(`INSERT INTO deposits (id, user_id, name, kind, principal, currency, annual_rate, starts_on, ends_on, opening_entry_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [key, request.owner, input.name, input.kind,
        input.principal, input.currency, input.annualRate, input.start, input.end, entry]);
      return deposit(run, request, key);
    });
    response.status(201).json(json(result));
  });

  router.put('/deposits/:id', async (request, response) => {
    const input = terms(request.body || {});
    if (input.card) fail(400, 'A funding card can only be selected when creating a deposit');
    const result = await write(request.owner, async run => {
      const previous = await deposit(run, request);
      const currencyChanged = previous.currency !== input.currency;
      if (previous.funded_from_card &&
          (currencyChanged || previous.starts_on !== input.start || cents(previous.principal) !== cents(input.principal))) {
        fail(400, 'Opening amount, date and currency are linked to a card expense');
      }
      const [conflict] = await run(`SELECT id FROM deposit_topups WHERE deposit_id = ?
        AND (? OR ? OR occurred_on < ? OR occurred_on >= ?)
        UNION ALL SELECT id FROM deposit_movements WHERE deposit_id = ?
        AND (? OR occurred_on < ? OR occurred_on > ? OR (kind = 'WITHDRAWAL' AND ? IS NOT NULL)) LIMIT 1`,
      [previous.id, input.kind === 'FIXED', currencyChanged, input.start, input.end,
        previous.id, currencyChanged, input.start, input.end, input.end]);
      if (conflict) fail(400, 'Existing deposit movements are incompatible with the new terms');
      await requirePrincipal(run, previous.id, input.principal);
      await run(`UPDATE deposits SET name = ?, kind = ?, principal = ?, currency = ?, annual_rate = ?, starts_on = ?, ends_on = ?
                 WHERE id = ? AND user_id = ?`,
      [input.name, input.kind, input.principal, input.currency, input.annualRate, input.start, input.end, previous.id, request.owner]);
      return deposit(run, request);
    });
    response.json(json(result));
  });

  router.delete('/deposits/:id', async (request, response) => {
    const result = await write(request.owner, run =>
      run('DELETE FROM deposits WHERE id = ? AND user_id = ?', [id(request.params.id), request.owner]));
    if (!result.affectedRows) fail(404, 'Not found');
    response.sendStatus(204);
  });

  for (const [path, table, link] of [
    ['top-ups', 'deposit_topups', 'expense_entry_id'], ['movements', 'deposit_movements', 'income_entry_id']
  ]) {
    const topUp = path === 'top-ups';
    const endpoint = '/deposits/:id/' + path;
    router.get(endpoint, async (request, response) => {
      await deposit(query, request);
      const options = { owner: request.owner, query: { ...request.query, deposit: request.params.id } };
      const filters = { deposit: ['deposit_id = ?', id] };
      if (topUp) Object.assign(filters, require('./records.cjs').ranges);
      else filters.kind = ['kind = ?', value => pick(value, movementKinds)];
      response.json(await page(options, `(SELECT m.*, e.card_id, d.user_id FROM ${table} m
        JOIN deposits d ON d.id = m.deposit_id LEFT JOIN entries e ON e.id = m.${link}) history`,
      'id, amount, occurred_on, card_id' + (topUp ? '' : ', kind'),
      topUp ? { occurredOn: 'occurred_on', amount: 'amount' } : { occurredOn: 'occurred_on' }, ['occurredOn', 'desc'], filters));
    });

    router.post(endpoint, async (request, response) => {
      const body = request.body || {};
      const amount = positive(body.amount);
      const cardId = id(body.cardId);
      const occurredOn = date(body.occurredOn);
      const kind = topUp ? 'TOP_UP' : pick(body.kind, movementKinds);
      const key = randomUUID();
      await write(request.owner, async run => {
        const account = await deposit(run, request);
        if (topUp && account.kind !== 'REPLENISHABLE') fail(400, 'Only replenishable deposits accept top-ups');
        if (kind === 'WITHDRAWAL' && account.ends_on) fail(400, 'Withdrawals are only available for indefinite deposits');
        if (occurredOn < account.starts_on ||
            (account.ends_on && (topUp ? occurredOn >= account.ends_on : occurredOn > account.ends_on))) {
          fail(400, 'Movement date must fall within deposit term');
        }
        const entry = await operationEntry(run, request.owner, account, cardId, amount, occurredOn, kind);
        await run(`INSERT INTO ${table} (id, deposit_id, amount, occurred_on, ${link}${topUp ? '' : ', kind'})
           VALUES (?, ?, ?, ?, ?${topUp ? '' : ', ?'})`, [key, account.id, amount, occurredOn, entry, ...(topUp ? [] : [kind])]);
        if (kind === 'WITHDRAWAL') await requirePrincipal(run, account.id, account.principal);
      });
      response.status(201).json({ id: key, amount: Number(amount), cardId, occurredOn, ...(topUp ? {} : { kind }) });
    });

    router.delete(endpoint + '/:movement', async (request, response) => {
      await write(request.owner, async run => {
        const account = await deposit(run, request);
        const key = id(request.params.movement);
        const operation = await one(run, `SELECT ${link} AS entry FROM ${table} WHERE id = ? AND deposit_id = ?`, [key, account.id]);
        await run(`DELETE FROM ${table} WHERE id = ? AND deposit_id = ?`, [key, account.id]);
        if (topUp) await requirePrincipal(run, account.id, account.principal);
        if (operation.entry) await run('DELETE FROM entries WHERE user_id = ? AND id = ?', [request.owner, operation.entry]);
      });
      response.sendStatus(204);
    });
  }

  router.get('/deposits/:id/balance', async (request, response) => {
    const asOf = date(request.query.asOf, true) ?? today();
    const result = await transaction(async run => {
      const account = await deposit(run, request);
      const [balance] = await run(`SELECT COALESCE((SELECT SUM(amount) FROM deposit_principal_changes
        WHERE deposit_id = ? AND occurred_on <= ?), 0) AS movements,
        COALESCE((SELECT SUM(amount) FROM deposit_movements WHERE deposit_id = ?
        AND kind = 'INTEREST' AND occurred_on <= ?), 0) AS paid`, [account.id, asOf, account.id, asOf]);
      return { principal: asOf < account.starts_on ? 0 : money(cents(account.principal) + cents(balance.movements)),
        interestPaid: Number(balance.paid) };
    });
    response.json(result);
  });

  router.get('/deposits/:id/calculation', async (request, response) => {
    const result = await transaction(async run => {
      const account = await deposit(run, request);
      const unit = pick(request.query.unit || 'PERIOD', ['DAY', 'MONTH', 'PERIOD']);
      const from = date(request.query.from, true) ?? account.starts_on;
      const requestedEnd = date(request.query.to, true);
      if (from < account.starts_on || (account.ends_on && from >= account.ends_on) || (requestedEnd && unit !== 'PERIOD')) {
        fail(400, 'Invalid calculation start or period');
      }
      const now = today();
      let to = unit === 'DAY' ? addDays(from, 1) : unit === 'MONTH' ? addMonths(from, 1) :
        requestedEnd ?? account.ends_on ?? (now > from ? now : addDays(from, 1));
      if (unit !== 'PERIOD' && account.ends_on && to > account.ends_on) to = account.ends_on;
      if (date(to) <= from || (account.ends_on && to > account.ends_on)) fail(400, 'Invalid calculation end');
      const { principalChange, movementInterestChange, ...calculation } = calculate(account, await changes(run, account.id), from, to);
      return calculation;
    });
    response.json(result);
  });

  router.get('/deposits/:id/monthly', async (request, response) => {
    const count = Number(request.query.months ?? 12);
    if (!Number.isInteger(count) || count < 1 || count > 24) fail(400, 'months must be between 1 and 24');
    const now = today();
    const through = date(request.query.through, true) ?? now;
    const result = await transaction(async run => {
      const account = await deposit(run, request);
      const lastDate = [through, now, account.ends_on].filter(Boolean).sort()[0];
      const lastMonth = lastDate.slice(0, 7) + '-01';
      const firstMonth = account.starts_on.slice(0, 7) + '-01';
      if (lastMonth < firstMonth) return [];
      const history = await changes(run, account.id);
      const payouts = await run(`SELECT LEFT(occurred_on, 7) AS month, SUM(amount) AS paid FROM deposit_movements
        WHERE deposit_id = ? AND kind = 'INTEREST' AND occurred_on <= ? GROUP BY LEFT(occurred_on, 7)`, [account.id, now]);
      const paid = new Map(payouts.map(row => [row.month, Number(row.paid)]));
      const months = [];
      for (let index = 0; index < count; index++) {
        const month = addMonths(lastMonth, -index);
        if (month < firstMonth) break;
        const from = month < account.starts_on ? account.starts_on : month;
        const next = addMonths(month, 1);
        const to = account.ends_on && account.ends_on < next ? account.ends_on : next;
        const { days, currency, closingBalance, ...summary } = calculate(account, history, from, to);
        months.push({ month, ...summary, interestPaid: paid.get(month.slice(0, 7)) ?? 0, projected: to > now });
      }
      return months;
    });
    response.json(result);
  });
  return router;
}

module.exports = { depositRoutes };
