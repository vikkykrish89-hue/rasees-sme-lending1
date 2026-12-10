'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS banks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  short_name TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'OM',
  color TEXT NOT NULL DEFAULT '#0f766e',
  is_islamic INTEGER NOT NULL DEFAULT 0,
  base_rate REAL NOT NULL,
  config TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cr_number TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sector TEXT NOT NULL,
  legal_form TEXT NOT NULL DEFAULT 'LLC',
  established_year INTEGER NOT NULL,
  employees INTEGER NOT NULL DEFAULT 1,
  city TEXT NOT NULL DEFAULT 'Muscat',
  riyada_card INTEGER NOT NULL DEFAULT 0,
  owner_name TEXT,
  owner_bureau_score INTEGER,
  is_anchor INTEGER NOT NULL DEFAULT 0,
  anchor_rating TEXT,
  profile TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('SME','BANK_OFFICER','BANK_ADMIN','ANCHOR','PLATFORM_ADMIN')),
  bank_id TEXT REFERENCES banks(id),
  company_id INTEGER REFERENCES companies(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS data_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  provider TEXT,
  consent_ref TEXT,
  payload TEXT,
  fetched_at TEXT,
  UNIQUE (company_id, type)
);

CREATE TABLE IF NOT EXISTS programs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_id TEXT NOT NULL REFERENCES banks(id),
  anchor_company_id INTEGER NOT NULL REFERENCES companies(id),
  type TEXT NOT NULL CHECK (type IN ('REVERSE_FACTORING','DEALER_FIN')),
  name TEXT NOT NULL,
  program_limit REAL NOT NULL,
  spread REAL NOT NULL,
  advance_rate REAL NOT NULL,
  max_tenor_days INTEGER NOT NULL,
  members TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_company_id INTEGER NOT NULL REFERENCES companies(id),
  buyer_company_id INTEGER REFERENCES companies(id),
  buyer_name TEXT NOT NULL,
  buyer_cr TEXT,
  buyer_rating TEXT NOT NULL DEFAULT 'B',
  invoice_no TEXT NOT NULL,
  amount REAL NOT NULL,
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  confirmed_by_buyer INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'SME',
  fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  bank_id TEXT NOT NULL REFERENCES banks(id),
  product_code TEXT NOT NULL,
  structure TEXT NOT NULL DEFAULT 'CONVENTIONAL',
  amount REAL NOT NULL,
  tenor_months INTEGER NOT NULL,
  purpose TEXT,
  contract_value REAL,
  program_id INTEGER REFERENCES programs(id),
  invoice_ids TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  score REAL,
  grade TEXT,
  recommendation TEXT,
  score_json TEXT,
  offer_json TEXT,
  decision_json TEXT,
  stp INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  submitted_at TEXT,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS registry (
  fingerprint TEXT PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  bank_id TEXT NOT NULL,
  application_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  registered_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS facilities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  application_id INTEGER NOT NULL UNIQUE REFERENCES applications(id),
  bank_id TEXT NOT NULL REFERENCES banks(id),
  company_id INTEGER NOT NULL REFERENCES companies(id),
  product_code TEXT NOT NULL,
  structure TEXT NOT NULL,
  principal REAL NOT NULL,
  rate REAL NOT NULL,
  tenor_months INTEGER NOT NULL,
  grade TEXT,
  pd REAL,
  lgd REAL,
  disbursed_at TEXT NOT NULL,
  maturity_date TEXT NOT NULL,
  outstanding REAL NOT NULL,
  total_repayable REAL NOT NULL,
  repaid REAL NOT NULL DEFAULT 0,
  schedule TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE'
);

CREATE TABLE IF NOT EXISTS repayments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  facility_id INTEGER NOT NULL REFERENCES facilities(id),
  amount REAL NOT NULL,
  paid_at TEXT NOT NULL,
  reference TEXT
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  user_id INTEGER,
  actor TEXT,
  bank_id TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  details TEXT
);

CREATE INDEX IF NOT EXISTS idx_app_bank ON applications(bank_id, status);
CREATE INDEX IF NOT EXISTS idx_app_company ON applications(company_id);
CREATE INDEX IF NOT EXISTS idx_inv_supplier ON invoices(supplier_company_id);
CREATE INDEX IF NOT EXISTS idx_inv_fp ON invoices(fingerprint);
`;

let db = null;

function open(file) {
  if (db) db.close();
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate();
  return db;
}

/** Additive migrations for databases created by earlier versions. */
function migrate() {
  const has = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  const add = (table, col, type) => { if (!has(table, col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`); };
  add('applications', 'ai_memo', 'TEXT');
  add('invoices', 'einvoice_uuid', 'TEXT');
  add('invoices', 'fawtara_status', 'TEXT');
  add('invoices', 'fawtara_checked_at', 'TEXT');
  add('invoices', 'erp_ref', 'TEXT');
  add('facilities', 'lms_account_no', 'TEXT');
  add('facilities', 'lms_synced_at', 'TEXT');
  db.exec(`
CREATE TABLE IF NOT EXISTS connectors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('company','bank')),
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  last_sync_at TEXT,
  last_result TEXT,
  UNIQUE (owner_type, owner_id, kind)
);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  company TEXT,
  role TEXT,
  segment TEXT,
  email TEXT,
  phone TEXT,
  notes TEXT,
  channel TEXT NOT NULL DEFAULT 'CHAT',
  status TEXT NOT NULL DEFAULT 'NEW',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS meetings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER NOT NULL REFERENCES leads(id),
  starts_at TEXT NOT NULL UNIQUE,
  duration_min INTEGER NOT NULL DEFAULT 30,
  topic TEXT,
  status TEXT NOT NULL DEFAULT 'BOOKED',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);`);
}

function conn() {
  if (!db) throw new Error('Database not opened');
  return db;
}

const one = (sql, ...p) => conn().prepare(sql).get(...p) || null;
const all = (sql, ...p) => conn().prepare(sql).all(...p);
const run = (sql, ...p) => conn().prepare(sql).run(...p);

function tx(fn) {
  conn().exec('BEGIN');
  try {
    const r = fn();
    conn().exec('COMMIT');
    return r;
  } catch (e) {
    conn().exec('ROLLBACK');
    throw e;
  }
}

const parse = (s, fallback = null) => {
  if (s === null || s === undefined) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
};

function audit({ user, action, entity, entityId, details, bankId }) {
  run(
    'INSERT INTO audit (user_id, actor, bank_id, action, entity, entity_id, details) VALUES (?,?,?,?,?,?,?)',
    user ? user.id : null,
    user ? `${user.name} (${user.role})` : 'system',
    bankId || (user && user.bank_id) || null,
    action,
    entity || null,
    entityId !== undefined && entityId !== null ? String(entityId) : null,
    details ? JSON.stringify(details) : null
  );
}

module.exports = { open, conn, one, all, run, tx, parse, audit };
