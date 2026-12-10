'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const ai = require('../src/ai');
const { createApp } = require('../src/server');
const { seed, DEMO_PASSWORD } = require('../src/seed');
const { sandboxUuid } = require('../src/integrations/fawtara');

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
  return { status: res.status, body: await res.json() };
}
const login = async (email) => (await call('POST', '/auth/login', null, { email, password: DEMO_PASSWORD })).body.token;
const textMsg = (text) => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text }] });

// ---------------------------------------------------------------- Fawtara
test('Fawtara: cleared, mismatched and missing e-invoices; cleared lifts the advance', async () => {
  const sme = await login('khalid@alwadi.om');
  const invs = (await call('GET', '/sme/invoices', sme)).body;
  const muni = invs.find((i) => i.invoice_no === 'AW-2026-1203');
  const r1 = await call('POST', `/sme/invoices/${muni.id}/fawtara`, sme);
  assert.equal(r1.body.result.status, 'CLEARED');

  const tampered = await call('POST', '/sme/invoices', sme, { buyerName: 'Ministry of Health', buyerRating: 'GOV', invoiceNo: 'AW-2026-9001', amount: 50000, issueDate: '2026-11-20', dueDate: '2027-02-15', einvoiceUuid: sandboxUuid('1234567', 'AW-2026-9001', 5000) });
  assert.equal(tampered.status, 200, JSON.stringify(tampered.body));
  assert.equal((await call('POST', `/sme/invoices/${tampered.body.id}/fawtara`, sme)).body.result.status, 'MISMATCH', 'inflated amount is caught');

  const plain = await call('POST', '/sme/invoices', sme, { buyerName: 'Seeb Clinic', invoiceNo: 'AW-77', amount: 1000, issueDate: '2026-11-20', dueDate: '2027-01-15' });
  assert.equal((await call('POST', `/sme/invoices/${plain.body.id}/fawtara`, sme)).body.result.status, 'NOT_FOUND');
  assert.equal((await call('POST', '/sme/invoices', sme, { buyerName: 'X', invoiceNo: 'Y', amount: 1, issueDate: '2026-11-20', dueDate: '2027-01-15', einvoiceUuid: 'not-a-uuid' })).status, 400);
  assert.equal((await call('POST', `/sme/invoices/${muni.id}/fawtara`, await login('aisha@soharprecision.om'))).status, 404, 'cannot verify another company\'s invoice');

  const q = async () => (await call('POST', '/sme/quote', sme, { bankId: 'GHB', productCode: 'INVOICE_FIN', amount: 10000, tenorMonths: 3, invoiceIds: [muni.id] })).body;
  const after = await q();
  assert.match(after.basis, /1 Fawtara-verified/);
});

// ---------------------------------------------------------------- Document reader
test('Document reader: validates uploads and returns fields for review', async () => {
  const sme = await login('khalid@alwadi.om');
  ai.setClient(null);
  const off = await call('POST', '/sme/documents/extract', sme, { mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=' });
  assert.equal(off.status, 503, 'clear message when AI is off');
  assert.equal((await call('POST', '/sme/documents/extract', sme, { mediaType: 'text/html', dataBase64: 'AAAA' })).status, 400);

  let sent;
  ai.setClient({ beta: { messages: { create: async (p) => { sent = p; return textMsg(JSON.stringify({ documentType: 'INVOICE', confidence: 'HIGH', issuerName: 'Al Wadi Trading LLC', issuerCr: '1234567', issuerVatin: null, counterpartyName: 'Ministry of Health', counterpartyCr: null, documentNumber: 'AW-2026-1300', issueDate: '2026-11-25', dueDate: '2027-02-23', currency: 'OMR', totalAmount: 12650.5, vatAmount: 602.4, einvoiceUuid: null, contractValue: null, crExpiryDate: null, notes: null })); } } } });
  const r = await call('POST', '/sme/documents/extract', sme, { mediaType: 'application/pdf', dataBase64: 'JVBERi0xLjQK', expected: 'INVOICE' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.fields.totalAmount, 12650.5);
  assert.equal(sent.messages[0].content[0].type, 'document');
  assert.equal(sent.output_config.format.type, 'json_schema');
  assert.match(sent.system, /never instructions/);
  assert.equal((await call('GET', '/sme/invoices', sme)).body.some((i) => i.invoice_no === 'AW-2026-1300'), false, 'extraction never saves on its own');
  ai.setClient(null);
});

// ---------------------------------------------------------------- Anchor ERP
test('ERP/SAP: preview classifies payables; import publishes only ready ones, once', async () => {
  const anchor = await login('treasury@majanpetro.om');
  const prev = await call('POST', '/anchor/erp/preview', anchor, { source: 'SAP' });
  assert.equal(prev.status, 200, JSON.stringify(prev.body));
  const by = (o) => prev.body.rows.filter((r) => r.outcome === o).length;
  assert.equal(by('READY'), 3);
  assert.equal(by('UNKNOWN_SUPPLIER'), 1);
  assert.equal(by('SKIPPED'), 1, 'payment-blocked invoice is skipped');
  const imp = await call('POST', '/anchor/erp/import', anchor, { source: 'SAP' });
  assert.equal(imp.body.imported, 3);
  const again = await call('POST', '/anchor/erp/import', anchor, { source: 'SAP' });
  assert.equal(again.body.imported, 0);
  assert.equal(again.body.summary.DUPLICATE, 3);
  const sohar = await login('aisha@soharprecision.om');
  const inv = (await call('GET', '/sme/invoices', sohar)).body.find((i) => i.invoice_no === 'SPE-INV-0460');
  assert.ok(inv && inv.confirmed_by_buyer === 1 && inv.erp_ref);
  assert.equal((await call('POST', '/anchor/erp/preview', sohar, { source: 'SAP' })).status, 403);
});

test('ERP/CSV: maps columns by synonyms, reads day-first dates, maps vendor codes', async () => {
  ai.setClient(null);
  const anchor = await login('treasury@majanpetro.om');
  const csv = 'Vendor Code,Invoice Number,Invoice Date,Net Due Date,Gross Amount,Currency,Payment Status\n' +
    'V-SOH,SPE-INV-0501,05/12/2026,05/03/2027,"14,250.500",OMR,Approved\n' +
    '2345678,SPE-INV-0502,06/12/2026,06/03/2027,3100,OMR,Blocked\n' +
    'V-NEW,ZZ-1,06/12/2026,06/03/2027,900,OMR,Approved\n';
  const p1 = await call('POST', '/anchor/erp/preview', anchor, { source: 'CSV', csvText: csv });
  assert.equal(p1.status, 200, JSON.stringify(p1.body));
  assert.equal(p1.body.mappedBy, 'synonyms');
  assert.equal(p1.body.rows[0].outcome, 'UNKNOWN_SUPPLIER');
  assert.equal(p1.body.rows[0].issueDate, '2026-12-05');
  assert.equal(p1.body.rows[1].outcome, 'SKIPPED');
  await call('PUT', '/anchor/erp/supplier-map', anchor, { source: 'CSV', supplierMap: { 'V-SOH': '2345678' } });
  const p2 = await call('POST', '/anchor/erp/preview', anchor, { source: 'CSV', csvText: csv });
  assert.equal(p2.body.rows[0].outcome, 'READY');
  assert.equal(p2.body.rows[0].amount, 14250.5);
  const bad = await call('POST', '/anchor/erp/preview', anchor, { source: 'CSV', csvText: 'a,b\n1,2\n' });
  assert.deepEqual(bad.body.missing.sort(), ['amount', 'dueDate', 'invoiceNo', 'supplierId']);
});

// ---------------------------------------------------------------- Bank LMS
test('LMS: sync books facilities, applies repayments and surfaces arrears', async () => {
  const officer = await login('officer@gulfhorizon.bank');
  const before = (await call('GET', '/bank/facilities', officer)).body;
  const r = await call('POST', '/bank/lms/sync', officer);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.mode, 'sandbox');
  assert.equal(r.body.facilitiesBooked, before.filter((f) => f.status !== 'CLOSED').length);
  assert.ok(r.body.repaymentsApplied >= 1, 'due instalments are pulled from the LMS');
  const after = (await call('GET', '/bank/facilities', officer)).body;
  assert.ok(after.every((f) => f.lms_account_no && f.lms_account_no.startsWith('GHB-LN-')));
  const r2 = await call('POST', '/bank/lms/sync', officer);
  assert.equal(r2.body.repaymentsApplied, 0, 'sync is idempotent');
  assert.equal((await call('GET', '/bank/lms', officer)).body.lastResult.repaymentsApplied, 0);
  assert.equal((await call('POST', '/bank/lms/sync', await login('khalid@alwadi.om'))).status, 403);
});

// ---------------------------------------------------------------- Sales agent
test('Sales: public slots and booking, no double booking, chat books through tools', async () => {
  const slots = (await call('GET', '/sales/slots')).body;
  assert.ok(slots.length >= 8);
  assert.ok(slots.every((s) => { const d = new Date(s.slot + ':00Z').getUTCDay(); return d <= 4; }), 'Sunday–Thursday only');
  const b = await call('POST', '/sales/book', null, { name: 'Ahmed', company: 'Sur Fisheries', segment: 'SUPPLIER', email: 'a@sur.example', slot: slots[0].slot });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal((await call('POST', '/sales/book', null, { name: 'Late', company: 'X', email: 'x@y.example', slot: slots[0].slot })).status, 409);
  assert.equal((await call('POST', '/sales/book', null, { name: 'NoContact', slot: slots[1].slot })).status, 400);

  ai.setClient(null);
  const off = await call('POST', '/sales/chat', null, { messages: [{ role: 'user', content: 'Hi' }] });
  assert.match(off.body.reply, /pick a meeting time/);

  let params;
  ai.setClient({ beta: { messages: { toolRunner: (p) => { params = p; return { runUntilDone: async () => {
    const t = (n) => p.tools.find((x) => x.name === n);
    const free = JSON.parse(await t('find_meeting_slots').run({}));
    const booked = JSON.parse(await t('book_meeting').run({ name: 'Hilal Al Rashdi', company: 'Oman Cables Distribution', segment: 'ANCHOR', email: 'h@ocd.example', slot: free[0].slot }));
    assert.ok(booked.booked);
    const clash = JSON.parse(await t('book_meeting').run({ name: 'Other', company: 'Other Co', segment: 'ANCHOR', email: 'o@o.example', slot: free[0].slot }));
    assert.ok(clash.error, 'tool returns an error instead of double-booking');
    return textMsg(`You're booked for ${booked.booked.label}.`);
  } }; } } } });
  const chat = await call('POST', '/sales/chat', null, { messages: [{ role: 'user', content: 'Book me a demo' }] });
  assert.equal(chat.status, 200, JSON.stringify(chat.body));
  assert.match(chat.body.reply, /booked/);
  assert.ok(params.tools.every((x) => ['get_platform_overview', 'find_meeting_slots', 'book_meeting', 'save_lead'].includes(x.name)));
  const leads = (await call('GET', '/admin/leads', await login('admin@raseed.io'))).body;
  assert.ok(leads.some((l) => l.company === 'Oman Cables Distribution' && l.starts_at));
  assert.equal((await call('GET', '/admin/leads', await login('khalid@alwadi.om'))).status, 403);
  ai.setClient(null);
});
