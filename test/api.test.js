'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { createApp } = require('../src/server');
const { seed, DEMO_PASSWORD } = require('../src/seed');

let server, base;
test.before(async () => {
  db.open(':memory:');
  seed();
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => server.close());

async function call(method, path, token, body) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : await res.text() };
}
const login = async (email) => (await call('POST', '/auth/login', null, { email, password: DEMO_PASSWORD })).body.token;

test('auth: rejects bad password and unauthenticated access', async () => {
  assert.equal((await call('POST', '/auth/login', null, { email: 'khalid@alwadi.om', password: 'nope' })).status, 401);
  assert.equal((await call('GET', '/applications')).status, 401);
});

test('full journey: register → connect data → apply → bank decides → accept → disburse → repay', async () => {
  const reg = await call('POST', '/auth/register', null, {
    companyName: 'Muscat Medical Supplies LLC', crNumber: '7654321', sector: 'Healthcare', establishedYear: 2017, employees: 25,
    name: 'Test Owner', email: 'owner@muscatmed.om', password: 'secret123', riyadaCard: '1',
  });
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
  const sme = reg.body.token;

  // Cannot submit without consented data
  const early = await call('POST', '/applications', sme, { bankId: 'GHB', productCode: 'VAT_WC', amount: 20000, tenorMonths: 12, submit: true });
  assert.equal(early.status, 400);

  assert.equal((await call('POST', '/sme/sources/BANK_STATEMENTS/connect', sme, {})).status, 400, 'consent required');
  for (const t of ['BANK_STATEMENTS', 'VAT', 'BUREAU', 'TRADE']) {
    const r = await call('POST', `/sme/sources/${t}/connect`, sme, { consent: true });
    assert.equal(r.body.status, 'CONNECTED');
  }
  const elig = await call('GET', '/sme/eligibility', sme);
  assert.ok(elig.body.length > 0);

  const app = await call('POST', '/applications', sme, { bankId: 'GHB', productCode: 'TERM_LOAN', amount: 25000, tenorMonths: 24, purpose: 'Equipment', submit: true });
  assert.equal(app.status, 201, JSON.stringify(app.body));
  assert.ok(['UNDER_REVIEW', 'APPROVED'].includes(app.body.status));
  assert.equal(app.body.recommendation, undefined, 'SME must not see internal recommendation');
  const id = app.body.id;

  const officer = await login('officer@gulfhorizon.bank');
  const other = await login('officer@alsahel.bank');
  assert.equal((await call('GET', `/applications/${id}`, other)).status, 404, 'other bank cannot see');
  const full = await call('GET', `/applications/${id}`, officer);
  assert.ok(full.body.scoring.blocks.length === 6);

  if (full.body.status === 'UNDER_REVIEW') {
    const d = await call('POST', `/applications/${id}/decision`, officer, { action: 'COUNTER', amount: 20000, rate: 9.5, comment: 'Counter at lower amount', conditions: ['Quarterly management accounts'] });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.offer.amount, 20000);
  }
  assert.equal((await call('POST', `/applications/${id}/disburse`, officer)).status, 400, 'cannot disburse before acceptance');
  assert.equal((await call('POST', `/applications/${id}/accept`, sme)).body.status, 'OFFER_ACCEPTED');
  const letter = await call('GET', `/applications/${id}/offer-letter`, sme);
  assert.match(letter.body, /Offer Letter/);
  const fac = await call('POST', `/applications/${id}/disburse`, officer);
  assert.equal(fac.status, 200, JSON.stringify(fac.body));
  assert.equal(fac.body.schedule.length, 24);
  const rep = await call('POST', `/facilities/${fac.body.id}/repayments`, officer, { amount: fac.body.schedule[0].total });
  assert.equal(rep.body.schedule[0].paid, fac.body.schedule[0].total);
  const payoff = await call('POST', `/facilities/${fac.body.id}/repayments`, officer, { amount: rep.body.outstanding });
  assert.equal(payoff.body.status, 'CLOSED');
});

test('invoice registry blocks double financing across banks', async () => {
  const sme = await login('khalid@alwadi.om');
  const inv = { buyerName: 'Ministry of Health', buyerRating: 'GOV', invoiceNo: 'DUP-001', amount: 30000, issueDate: '2026-11-01', dueDate: '2027-01-30' };
  const i1 = (await call('POST', '/sme/invoices', sme, inv)).body;
  const i2 = (await call('POST', '/sme/invoices', sme, { ...inv, invoiceNo: 'dup 001' })).body; // same invoice, re-keyed
  assert.equal(i1.fingerprint, i2.fingerprint);
  const a1 = await call('POST', '/applications', sme, { bankId: 'GHB', productCode: 'INVOICE_FIN', amount: 20000, tenorMonths: 3, invoiceIds: [i1.id], submit: true });
  assert.equal(a1.status, 201);
  const a2 = await call('POST', '/applications', sme, { bankId: 'ASIB', productCode: 'INVOICE_FIN', amount: 20000, tenorMonths: 3, structure: 'ISLAMIC', invoiceIds: [i2.id], submit: true });
  assert.equal(a2.status, 201);
  const officer = await login('officer@alsahel.bank');
  const view = await call('GET', `/applications/${a2.body.id}`, officer);
  assert.ok(view.body.scoring.flags.some((f) => f.code === 'DUPLICATE_INVOICE'));
  assert.equal(view.body.recommendation, 'DECLINE');
});

test('bank isolation, role guards and admin config validation', async () => {
  const sme = await login('khalid@alwadi.om');
  assert.equal((await call('GET', '/bank/dashboard', sme)).status, 403);
  const officer = await login('officer@gulfhorizon.bank');
  assert.equal((await call('PUT', '/bank/config', officer, {})).status, 403);
  const admin = await login('admin@gulfhorizon.bank');
  const bad = await call('PUT', '/bank/config', admin, { config: { scorecard: { gradeCutoffs: { A: 50, B: 60, C: 40, D: 30 } } } });
  assert.equal(bad.status, 400);
  const ok = await call('PUT', '/bank/config', admin, { config: { policy: { autoApproveMaxAmount: 75000 } }, baseRate: 5.25 });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.config.policy.autoApproveMaxAmount, 75000);
  const dash = await call('GET', '/bank/dashboard', officer);
  assert.ok(dash.body.totals.disbursed > 0);
});

test('anchor uploads payable → supplier gets reverse factoring with anchor uplift', async () => {
  const anchor = await login('treasury@majanpetro.om');
  const up = await call('POST', '/anchor/payables', anchor, { supplierCr: '2345678', invoiceNo: 'MPC-PO-99001', amount: 40000, issueDate: '2026-11-20', dueDate: '2027-02-15' });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(up.body.confirmed_by_buyer, 1);
  assert.equal((await call('POST', '/anchor/payables', anchor, { supplierCr: '3456789', invoiceNo: 'X', amount: 1, issueDate: '2026-11-20', dueDate: '2027-02-15' })).status, 400, 'non-member rejected');
  const sme = await login('aisha@soharprecision.om');
  const programs = (await call('GET', '/sme/programs', sme)).body;
  const rf = programs.find((p) => p.type === 'REVERSE_FACTORING');
  const app = await call('POST', '/applications', sme, { bankId: 'GHB', productCode: 'REVERSE_FACTORING', amount: 38000, tenorMonths: 3, programId: rf.id, invoiceIds: [up.body.id], submit: true });
  assert.equal(app.status, 201, JSON.stringify(app.body));
  const officer = await login('officer@gulfhorizon.bank');
  const full = (await call('GET', `/applications/${app.body.id}`, officer)).body;
  assert.ok(full.scoring.anchorUplift);
});
