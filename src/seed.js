'use strict';
/* Demo data: two partner banks, five SMEs, two anchors, supply-chain programmes and a live pipeline. */
const fs = require('fs');
const path = require('path');
const db = require('./db');
const auth = require('./auth');
const L = require('./services/lending');
const { defaultBankConfig } = require('./scoring/products');
const { sandboxUuid } = require('./integrations/fawtara');

const DEMO_PASSWORD = 'demo1234';

const addDays = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ts = (daysAgo, hour = 10) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - daysAgo); d.setUTCHours(hour, 0, 0, 0); return d.toISOString().replace('T', ' ').slice(0, 19); };

function seed() {
  // ---------------- banks (fictional demo institutions – rename to your partner bank in config)
  const banks = [
    {
      id: 'GHB', name: 'Gulf Horizon Bank', short: 'GHB', color: '#0f5d8c', islamic: 0, base: 5.5,
      cfg: defaultBankConfig(),
    },
    {
      id: 'ASIB', name: 'Al Sahel Islamic Bank', short: 'ASIB', color: '#1f7a4d', islamic: 1, base: 5.75,
      cfg: defaultBankConfig({
        policy: { minBureauScore: 550, autoApproveMaxAmount: 30000, excludedSectors: ['Real Estate'] },
        products: { POS_MCA: { enabled: false }, LPO_FIN: { maxAmount: 600000 } },
        scorecard: { weights: { cashflow: 0.32, tax: 0.18, bureau: 0.22, trade: 0.13, profile: 0.10, behaviour: 0.05 } },
      }),
    },
  ];
  for (const b of banks) {
    db.run('INSERT INTO banks (id, name, short_name, color, is_islamic, base_rate, config) VALUES (?,?,?,?,?,?,?)',
      b.id, b.name, b.short, b.color, b.islamic, b.base, JSON.stringify(b.cfg));
  }

  // ---------------- companies
  const companies = [
    { key: 'alwadi', cr: '1234567', name: 'Al Wadi Trading LLC', sector: 'Trading', year: 2016, emp: 42, city: 'Muscat', riyada: 1, owner: 'Khalid Al Harthy', ob: 765, profile: 'strong' },
    { key: 'sohar', cr: '2345678', name: 'Sohar Precision Engineering LLC', sector: 'Manufacturing', year: 2020, emp: 28, city: 'Sohar', riyada: 1, owner: 'Aisha Al Balushi', ob: 705, profile: 'average' },
    { key: 'nizwa', cr: '3456789', name: 'Nizwa Build & Contracting SPC', sector: 'Construction', year: 2022, emp: 60, city: 'Nizwa', riyada: 0, owner: 'Salim Al Kindi', ob: 560, profile: 'weak' },
    { key: 'dhofar', cr: '4567890', name: 'Dhofar Fresh Foods LLC', sector: 'Food & Beverage', year: 2024, emp: 15, city: 'Salalah', riyada: 1, owner: 'Maryam Al Shanfari', ob: 690, profile: 'startup' },
    { key: 'barka', cr: '5678901', name: 'Barka Building Materials Trading', sector: 'Trading', year: 2019, emp: 18, city: 'Barka', riyada: 1, owner: 'Hamed Al Rawahi', ob: 680, profile: 'average' },
    { key: 'majan', cr: '9000001', name: 'Majan Petrochemicals SAOG', sector: 'Manufacturing', year: 1998, emp: 1200, city: 'Sohar', anchor: 'A' },
    { key: 'cement', cr: '9000002', name: 'Batinah Cement Company SAOG', sector: 'Manufacturing', year: 2004, emp: 650, city: 'Sohar', anchor: 'BBB' },
  ];
  const C = {};
  for (const c of companies) {
    const r = db.run(
      `INSERT INTO companies (cr_number, name, sector, established_year, employees, city, riyada_card, owner_name, owner_bureau_score, is_anchor, anchor_rating, profile, legal_form)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      c.cr, c.name, c.sector, c.year, c.emp, c.city, c.riyada || 0, c.owner || null, c.ob || null, c.anchor ? 1 : 0, c.anchor || null, c.profile || null,
      c.name.includes('SAOG') ? 'SAOG' : c.name.includes('SPC') ? 'SPC' : 'LLC');
    C[c.key] = db.one('SELECT * FROM companies WHERE id = ?', r.lastInsertRowid);
  }

  // ---------------- users
  const users = [
    ['admin@raseed.io', 'Platform Admin', 'PLATFORM_ADMIN', null, null],
    ['officer@gulfhorizon.bank', 'Fatma Al Lawati', 'BANK_OFFICER', 'GHB', null],
    ['admin@gulfhorizon.bank', 'Rashid Al Siyabi', 'BANK_ADMIN', 'GHB', null],
    ['officer@alsahel.bank', 'Yousuf Al Hinai', 'BANK_OFFICER', 'ASIB', null],
    ['admin@alsahel.bank', 'Noor Al Farsi', 'BANK_ADMIN', 'ASIB', null],
    ['khalid@alwadi.om', 'Khalid Al Harthy', 'SME', null, C.alwadi.id],
    ['aisha@soharprecision.om', 'Aisha Al Balushi', 'SME', null, C.sohar.id],
    ['salim@nizwabuild.om', 'Salim Al Kindi', 'SME', null, C.nizwa.id],
    ['maryam@dhofarfresh.om', 'Maryam Al Shanfari', 'SME', null, C.dhofar.id],
    ['hamed@barkabm.om', 'Hamed Al Rawahi', 'SME', null, C.barka.id],
    ['treasury@majanpetro.om', 'Majan Treasury Team', 'ANCHOR', null, C.majan.id],
    ['sales@batinahcement.om', 'Batinah Cement Sales Ops', 'ANCHOR', null, C.cement.id],
  ];
  const U = {};
  const hash = auth.hashPassword(DEMO_PASSWORD);
  for (const [email, name, role, bank, company] of users) {
    const r = db.run('INSERT INTO users (email, name, password_hash, role, bank_id, company_id) VALUES (?,?,?,?,?,?)', email, name, hash, role, bank, company);
    U[email] = db.one('SELECT * FROM users WHERE id = ?', r.lastInsertRowid);
  }
  const ghbOfficer = U['officer@gulfhorizon.bank'];
  const asibOfficer = U['officer@alsahel.bank'];

  // ---------------- data sources (customer consent)
  const connect = (key, types) => { const u = Object.values(U).find((x) => x.company_id === C[key].id); for (const t of types) L.connectSource(u, C[key].id, t); };
  connect('alwadi', ['BANK_STATEMENTS', 'VAT', 'BUREAU', 'TRADE']);
  connect('sohar', ['BANK_STATEMENTS', 'VAT', 'BUREAU', 'TRADE']);
  connect('nizwa', ['BANK_STATEMENTS', 'VAT', 'BUREAU', 'TRADE']);
  connect('dhofar', ['BANK_STATEMENTS', 'BUREAU', 'POS']);
  connect('barka', ['BANK_STATEMENTS', 'VAT', 'BUREAU', 'TRADE']);

  // ---------------- supply chain programmes
  const rf = db.run('INSERT INTO programs (bank_id, anchor_company_id, type, name, program_limit, spread, advance_rate, max_tenor_days, members) VALUES (?,?,?,?,?,?,?,?,?)',
    'GHB', C.majan.id, 'REVERSE_FACTORING', 'Majan Petrochemicals Supplier Finance', 2000000, 1.0, 0.95, 120, JSON.stringify([C.sohar.id, C.alwadi.id])).lastInsertRowid;
  const dealer = db.run('INSERT INTO programs (bank_id, anchor_company_id, type, name, program_limit, spread, advance_rate, max_tenor_days, members) VALUES (?,?,?,?,?,?,?,?,?)',
    'ASIB', C.cement.id, 'DEALER_FIN', 'Batinah Cement Distributor Finance', 1000000, 1.5, 1.0, 90, JSON.stringify([C.barka.id])).lastInsertRowid;

  // ---------------- invoices
  const smeUser = (key) => Object.values(U).find((x) => x.company_id === C[key].id);
  // opts.einvoice: the invoice was issued through Fawtara, so it carries a (sandbox) e-invoice UUID.
  const inv = (key, buyerName, buyerCr, rating, no, amount, issue, due, opts = {}) =>
    L.createInvoice(opts.user || smeUser(key), { supplierCompanyId: C[key].id, buyerName, buyerCr, buyerRating: rating, invoiceNo: no, amount, issueDate: addDays(issue), dueDate: addDays(due), source: opts.source || 'SME', confirmed: !!opts.confirmed,
      einvoiceUuid: opts.einvoice || opts.source === 'ANCHOR' ? sandboxUuid(C[key].cr_number, no, amount) : null });
  const w1 = inv('alwadi', 'Ministry of Health', null, 'GOV', 'AW-2026-1187', 28500, -20, 70, { einvoice: true });
  const w2 = inv('alwadi', 'Oman Gulf Logistics SAOG', null, 'A', 'AW-2026-1192', 21250, -12, 48);
  inv('alwadi', 'Muscat Municipality', null, 'GOV', 'AW-2026-1203', 46800, -5, 85, { einvoice: true });
  const anchorUser = U['treasury@majanpetro.om'];
  const s1 = inv('sohar', C.majan.name, C.majan.cr_number, 'A', 'MPC-PO-77810', 64000, -30, 60, { user: anchorUser, source: 'ANCHOR', confirmed: true });
  const s2 = inv('sohar', C.majan.name, C.majan.cr_number, 'A', 'MPC-PO-77911', 38500, -18, 72, { user: anchorUser, source: 'ANCHOR', confirmed: true });
  inv('sohar', C.majan.name, C.majan.cr_number, 'A', 'MPC-PO-78102', 52750, -4, 86, { user: anchorUser, source: 'ANCHOR', confirmed: true });
  inv('sohar', 'Seeb Contracting LLC', null, 'B', 'SPE-INV-0442', 17900, -10, 50);
  inv('sohar', C.majan.name, C.majan.cr_number, 'A', 'SPE-INV-0451', 23400, -3, 57);
  const n1 = inv('nizwa', 'Barka Builders', null, 'C', 'NBC-118', 33000, -40, 50);
  inv('nizwa', 'Ministry of Transport', null, 'GOV', 'NBC-121', 41000, -15, 75);

  // ---------------- anchor ERP connector (SAP S/4HANA, sandbox) – SAP vendor codes mapped to CR numbers
  db.run('INSERT INTO connectors (owner_type, owner_id, kind, config) VALUES (?,?,?,?)', 'company', String(C.majan.id), 'SAP',
    JSON.stringify({ system: 'SAP S/4HANA (sandbox)', supplierMap: { '100234': C.sohar.cr_number, '100877': C.alwadi.cr_number } }));

  // ---------------- sales pipeline (from the website sales agent)
  const lead = (name, company, role, segment, email, notes, status = 'NEW') => db.run('INSERT INTO leads (name, company, role, segment, email, notes, channel, status) VALUES (?,?,?,?,?,?,?,?)', name, company, role, segment, email, notes, 'CHAT', status).lastInsertRowid;
  const l1 = lead('Saif Al Maskari', 'Duqm Steel Fabrication SAOC', 'CFO', 'ANCHOR', 'cfo@duqmsteel.example', 'About 140 suppliers, 60–90 day terms; interested in supplier finance.', 'MEETING_BOOKED');
  lead('Laila Al Abri', 'Muscat Office Supplies', 'Owner', 'SUPPLIER', 'laila@mos.example', 'Supplies two ministries; wants invoice finance.');
  const slot = require('./ai/sales').freeSlots({ limit: 3 })[2];
  if (slot) db.run('INSERT INTO meetings (lead_id, starts_at, topic) VALUES (?,?,?)', l1, slot.slot, 'Supplier finance programme for Duqm Steel suppliers');

  // ---------------- applications
  const sub = (key, body) => L.createApplication(smeUser(key), { ...body, submit: true });

  // 1) Al Wadi – VAT line at GHB: reviewed, approved, accepted, disbursed 5 months ago with repayments
  const a1 = sub('alwadi', { bankId: 'GHB', productCode: 'VAT_WC', amount: 150000, tenorMonths: 12, purpose: 'Working capital for Ramadan stock build-up', structure: 'CONVENTIONAL' });
  L.decide(ghbOfficer, a1.id, { action: 'APPROVE', comment: 'Strong VAT history and cash flow. Approved per model.' });
  L.acceptOffer(smeUser('alwadi'), a1.id);
  const f1 = L.disburse(ghbOfficer, a1.id, { at: addDays(-165) });
  for (let i = 0; i < 4; i++) L.recordRepayment(ghbOfficer, f1.id, { amount: f1.schedule[i].total, paidAt: f1.schedule[i].dueDate, reference: `DD-${i + 1}` });

  // 2) Al Wadi – invoice financing at GHB: straight-through approved, awaiting customer acceptance
  sub('alwadi', { bankId: 'GHB', productCode: 'INVOICE_FIN', amount: 42000, tenorMonths: 3, purpose: 'Bridge government receivables', invoiceIds: [w1.id, w2.id], structure: 'CONVENTIONAL' });

  // 3) Sohar – reverse factoring on Majan-confirmed invoices: disbursed
  const a3 = sub('sohar', { bankId: 'GHB', productCode: 'REVERSE_FACTORING', amount: 97000, tenorMonths: 3, programId: rf, invoiceIds: [s1.id, s2.id], purpose: 'Early payment on Majan POs', structure: 'CONVENTIONAL' });
  if (a3.status === 'UNDER_REVIEW') L.decide(ghbOfficer, a3.id, { action: 'APPROVE', comment: 'Anchor-confirmed receivables, Majan risk.' });
  L.acceptOffer(smeUser('sohar'), a3.id);
  L.disburse(ghbOfficer, a3.id, { at: addDays(-14) });

  // 4) Sohar – Islamic term finance at ASIB: pending review
  sub('sohar', { bankId: 'ASIB', productCode: 'TERM_LOAN', amount: 120000, tenorMonths: 36, purpose: 'CNC machining centre (capex)', structure: 'ISLAMIC' });

  // 5) Nizwa – term loan at GHB: model recommends decline, pending officer decision
  sub('nizwa', { bankId: 'GHB', productCode: 'TERM_LOAN', amount: 200000, tenorMonths: 48, purpose: 'Equipment purchase – excavators', structure: 'CONVENTIONAL' });

  // 6) Nizwa – invoice financing at ASIB: pending
  sub('nizwa', { bankId: 'ASIB', productCode: 'INVOICE_FIN', amount: 25000, tenorMonths: 3, invoiceIds: [n1.id], purpose: 'Payroll bridge', structure: 'ISLAMIC' });

  // 7) Barka – dealer finance at ASIB: disbursed 40 days ago
  const a7 = sub('barka', { bankId: 'ASIB', productCode: 'DEALER_FIN', amount: 20000, tenorMonths: 3, programId: dealer, purpose: 'Cement stock for Q4 projects', structure: 'ISLAMIC' });
  if (a7.status === 'UNDER_REVIEW') L.decide(asibOfficer, a7.id, { action: 'APPROVE', comment: 'Anchor programme member, purchase history verified.' });
  L.acceptOffer(smeUser('barka'), a7.id);
  L.disburse(asibOfficer, a7.id, { at: addDays(-40) });

  // 8) Dhofar – merchant cash advance at GHB: pending
  sub('dhofar', { bankId: 'GHB', productCode: 'POS_MCA', amount: 12000, tenorMonths: 6, purpose: 'Second outlet fit-out', structure: 'CONVENTIONAL' });

  // Spread timestamps for realistic dashboards
  const apps = db.all('SELECT id, status, stp FROM applications ORDER BY id');
  const ago = [160, 3, 20, 2, 4, 1, 45, 1];
  apps.forEach((a, i) => {
    const d = ago[i] ?? 1;
    const decidedHrs = a.stp ? 0 : 20 + i * 3;
    db.run('UPDATE applications SET created_at=?, submitted_at=?, updated_at=?, decided_at = CASE WHEN decided_at IS NULL THEN NULL ELSE ? END WHERE id=?',
      ts(d, 8), ts(d, 9), ts(Math.max(0, d - 1), 12), ts(d - decidedHrs / 24, 9 + (decidedHrs % 24)), a.id);
  });

  return { banks: banks.length, companies: companies.length, users: users.length, applications: apps.length, password: DEMO_PASSWORD };
}

if (require.main === module) {
  const file = process.env.RASEED_DB || path.join(__dirname, '..', 'data', 'raseed.db');
  if (process.argv.includes('--reset')) for (const f of [file, file + '-wal', file + '-shm']) if (fs.existsSync(f)) fs.unlinkSync(f);
  db.open(file);
  console.log('Seeded:', seed());
}

module.exports = { seed, DEMO_PASSWORD };
