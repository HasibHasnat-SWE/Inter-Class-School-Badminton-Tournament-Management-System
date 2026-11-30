require('dotenv').config();
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const connectionString = (process.env.DATABASE_URL || '').trim();

if (!connectionString) {
  throw new Error('DATABASE_URL must be defined in .env');
}

const isLocal =
  connectionString.includes('localhost') || connectionString.includes('127.0.0.1');

const pool = new Pool({
  connectionString,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  max: 10
});

async function query(text, params = []) {
  return pool.query(text, params);
}

async function withTransaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function initializeDatabase() {
  await query(`
    CREATE TABLE IF NOT EXISTS admins (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS teams (
      id SERIAL PRIMARY KEY,
      team_name TEXT NOT NULL UNIQUE,
      class_name TEXT NOT NULL,
      player1_id INTEGER NOT NULL,
      player2_id INTEGER NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE
    );

    CREATE TABLE IF NOT EXISTS students (
      id SERIAL PRIMARY KEY,
      generated_student_id TEXT UNIQUE,
      name TEXT NOT NULL,
      class_name TEXT NOT NULL,
      roll TEXT NOT NULL,
      mobile TEXT NOT NULL,
      team_id INTEGER NULL REFERENCES teams(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_students_class_roll
      ON students (LOWER(TRIM(class_name)), LOWER(TRIM(roll)));

    CREATE TABLE IF NOT EXISTS matches (
      id SERIAL PRIMARY KEY,
      round_number INTEGER NOT NULL,
      stage_type TEXT NOT NULL CHECK (stage_type IN ('KNOCKOUT', 'SEMIFINAL', 'FINAL')),
      team1_id INTEGER NOT NULL REFERENCES teams(id),
      team2_id INTEGER NOT NULL REFERENCES teams(id),
      team1_score TEXT NULL,
      team2_score TEXT NULL,
      winner_team_id INTEGER NULL REFERENCES teams(id),
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'FINISHED'))
    );

    CREATE TABLE IF NOT EXISTS inquiries (
      id SERIAL PRIMARY KEY,
      student_reference TEXT NOT NULL,
      mobile TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'UNRESOLVED' CHECK (status IN ('UNRESOLVED', 'RESOLVED')),
      admin_reply TEXT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await seedAdminFromEnv();
}

async function seedAdminFromEnv() {
  const adminAccounts = [
    { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD },
    { username: process.env.ADMIN_USERNAME_2, password: process.env.ADMIN_PASSWORD_2 },
    { username: process.env.ADMIN_USERNAME_3, password: process.env.ADMIN_PASSWORD_3 }
  ];

  if (!adminAccounts[0].username || !adminAccounts[0].password) {
    throw new Error('ADMIN_USERNAME and ADMIN_PASSWORD must be defined in .env');
  }

  for (const account of adminAccounts) {
    const username = (account.username || '').trim();
    const password = account.password || '';
    if (!username || !password) continue;

    const existing = await query(
      'SELECT id FROM admins WHERE LOWER(TRIM(username)) = LOWER($1)',
      [username]
    );

    if (existing.rows.length === 0) {
      const passwordHash = bcrypt.hashSync(password, 12);
      await query(
        'INSERT INTO admins (username, password_hash) VALUES ($1, $2)',
        [username, passwordHash]
      );
    }
  }
}

module.exports = {
  pool,
  query,
  withTransaction,
  initializeDatabase
};