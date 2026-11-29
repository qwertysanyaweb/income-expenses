const { Pool } = require('pg');
const { db, getConnection } = require('./db.cjs');

// Copy only durable records. Users with unverified email can request a new link.
const tables = {
  users: 'id email password_hash full_name email_verified_at',
  categories: 'id user_id kind name image image_type',
  cards: 'id user_id name currency initial_balance expires_on frozen',
  transfers: 'id user_id kind from_card_id to_card_id from_card_name to_card_name counterparty amount fee_percent fee currency occurred_on',
  entries: 'id user_id kind category_id card_id amount currency occurred_on description transfer_id exclude_from_totals',
  card_adjustments: 'id card_id amount note created_at',
  deposits: 'id user_id name kind principal currency annual_rate starts_on ends_on opening_entry_id',
  deposit_topups: 'id deposit_id amount occurred_on expense_entry_id',
  deposit_movements: 'id deposit_id kind amount occurred_on income_entry_id'
};

async function copy() {
  if (!process.env.PG_CONNECTION_STRING || !process.env.DB_NAME || !process.env.DB_USER) {
    throw new Error('Set PG_CONNECTION_STRING, DB_NAME and DB_USER before importing');
  }
  const source = new Pool({ connectionString: process.env.PG_CONNECTION_STRING });
  let postgres, mysql;
  try {
    postgres = await source.connect();
    mysql = await getConnection();
    await postgres.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await mysql.beginTransaction();
    for (const [table, fieldList] of Object.entries(tables)) {
      const fields = fieldList.split(' ');
      const [existing] = await mysql.execute('SELECT id FROM ' + table + ' LIMIT 1');
      if (existing.length) throw new Error('Target table must be empty: ' + table);
      const columns = fields.join(', ');
      const expressions = fields.map(field => {
        if (['email_verified_at', 'created_at'].includes(field)) {
          return `to_char(${field} AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')`;
        }
        if (field.endsWith('_on')) return field + '::text';
        return field;
      });
      const insert = 'INSERT INTO ' + table + ' (' + columns + ') VALUES (' + fields.map(() => '?').join(', ') + ')';
      let last = null;
      let count = 0;
      for (;;) {
        const { rows } = await postgres.query({
          text: 'SELECT ' + expressions.join(', ') + ' FROM ' + table +
            ' WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT 500',
          values: [last], rowMode: 'array'
        });
        if (!rows.length) break;
        for (const row of rows) await mysql.execute(insert, row);
        count += rows.length;
        last = rows.at(-1)[0];
      }
      console.log(table, count);
    }
    await mysql.commit();
  } catch (error) {
    if (mysql) await mysql.rollback();
    throw error;
  } finally {
    postgres?.release();
    mysql?.release();
    await Promise.all([source.end(), db.end()]);
  }
}

copy().catch(error => {
  console.error('Import aborted:', error.code || error.message);
  process.exitCode = 1;
});
