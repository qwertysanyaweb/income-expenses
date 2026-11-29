const mysql = require('mysql2/promise');

const db = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  charset: 'utf8mb4',
  timezone: 'Z',
  dateStrings: true,
  connectionLimit: 5,
  queueLimit: 50
});

async function getConnection() {
  const connection = await db.getConnection();
  try {
    // A hosting provider's init_connect can override the handshake charset.
    await connection.query('SET NAMES utf8mb4 COLLATE utf8mb4_general_ci');
    return connection;
  } catch (error) {
    connection.destroy();
    throw error;
  }
}

async function query(sql, params = []) {
  const connection = await getConnection();
  try {
    const [result] = await connection.execute(sql, params);
    return result;
  } finally {
    connection.release();
  }
}

async function transaction(work) {
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(async (sql, params) => {
      const [rows] = await connection.execute(sql, params);
      return rows;
    });
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = { db, getConnection, query, transaction };
