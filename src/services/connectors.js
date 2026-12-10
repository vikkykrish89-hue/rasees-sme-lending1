'use strict';
/** Platform-side logic for the integration agents: Fawtara, anchor ERP sync and bank LMS sync. */
const db = require('../db');
const L = require('./lending');
const fawtara = require('../integrations/fawtara');
const erp = require('../integrations/erp');
const lms = require('../integrations/lms');
const { mapColumns, REQUIRED } = require('../ai/erpMapper');

// ------------------------------------------------------------------ connectors table
function getConnector(ownerType, ownerId, kind) {
  const c = db.one('SELECT * FROM connectors WHERE owner_type = ? AND owner_id = ? AND kind = ?', ownerType, String(ownerId), kind);
  return c ? { ...c, config: db.parse(c.config, {}), last_result: db.parse(c.last_result) } : null;
}
function upsertConnector(ownerType, ownerId, kind, config) {
  db.run(`INSERT INTO connectors (owner_type, owner_id, kind, config) VALUES (?,?,?,?)
          ON CONFLICT(owner_type, owner_id, kind) DO UPDATE SET config = excluded.config`, ownerType, String(ownerId), kind, JSON.stringify(config));
  return getConnector(ownerType, ownerId, kind);
}
function recordRun(id, result) {
  db.run("UPDATE connectors SET last_sync_at = datetime('now'), last_result = ? WHERE id = ?", JSON.stringify(result), id);
}

// ------------------------------------------------------------------ Fawtara
async function verifyFawtara(user, invoiceId) {
  const inv = L.getInvoice(invoiceId);
  const supplier = L.getCompany(inv.supplier_company_id);
  const allowed = (user.role === 'SME' && inv.supplier_company_id === user.company_id) || (user.role === 'ANCHOR' && inv.buyer_company_id === user.company_id);
  if (!allowed) throw L.notFound('Invoice');
  const r = await fawtara.verifyInvoice({ sellerCr: supplier.cr_number, invoiceNo: inv.invoice_no, amount: inv.amount, uuid: inv.einvoice_uuid });
  db.run("UPDATE invoices SET fawtara_status = ?, fawtara_checked_at = datetime('now') WHERE id = ?", r.status, inv.id);
  db.audit({ user, action: 'FAWTARA_VERIFIED', entity: 'invoice', entityId: inv.id, details: r });
  return { invoice: L.getInvoice(inv.id), result: r };
}

// ------------------------------------------------------------------ anchor ERP
async function loadPayables(user, { source, csvText, mapping }) {
  const anchorId = user.company_id;
  if (source === 'SAP') {
    const conn = getConnector('company', anchorId, 'SAP') || upsertConnector('company', anchorId, 'SAP', { supplierMap: {} });
    const { live, payables } = await erp.fetchSapPayables(conn);
    return { conn, live, payables, mapping: null, mappedBy: 'SAP OData' };
  }
  if (source !== 'CSV') throw L.bad('Source must be SAP or CSV');
  if (!csvText || String(csvText).length > 2_000_000) throw L.bad('Attach a CSV export (up to 2 MB)');
  const { headers, records } = erp.parseCsv(csvText);
  if (!headers.length || !records.length) throw L.bad('The CSV has no rows');
  if (records.length > 2000) throw L.bad('Import up to 2,000 rows at a time');
  let mapped;
  if (mapping && typeof mapping === 'object') mapped = { mapping: Object.fromEntries(Object.entries(mapping).filter(([k, v]) => erp.FIELDS.includes(k) && headers.includes(v))), by: 'user' };
  else mapped = await mapColumns(headers, records);
  const missing = REQUIRED.filter((f) => !mapped.mapping[f]);
  const conn = getConnector('company', anchorId, 'CSV') || upsertConnector('company', anchorId, 'CSV', { supplierMap: {} });
  return { conn, live: false, headers, payables: missing.length ? [] : erp.payablesFromCsv(records, mapped.mapping), mapping: mapped.mapping, mappedBy: mapped.by, missing };
}

function classify(anchor, conn, payables) {
  const sapMap = (getConnector('company', anchor.id, 'SAP') || { config: {} }).config.supplierMap || {};
  const supplierMap = { ...sapMap, ...((conn && conn.config.supplierMap) || {}) };
  const programs = L.listPrograms({ anchorId: anchor.id });
  const members = new Set(programs.flatMap((p) => p.members));
  return payables.map((p) => {
    const row = { ...p };
    const cr = supplierMap[p.supplierId] || (/^\d{7}$/.test(p.supplierId) ? p.supplierId : null);
    const supplier = cr ? db.one('SELECT id, name, cr_number FROM companies WHERE cr_number = ?', cr) : null;
    row.supplierName = supplier ? supplier.name : null;
    row.supplierCr = cr;
    if (!(p.amount > 0) || !p.invoiceNo || !p.dueDate || !p.issueDate) return { ...row, outcome: 'ERROR', reason: 'Missing or invalid amount, number or dates' };
    if (p.dueDate <= p.issueDate) return { ...row, outcome: 'ERROR', reason: 'Due date is not after the invoice date' };
    if (!p.approved) return { ...row, outcome: 'SKIPPED', reason: 'Blocked for payment / not approved in the ERP' };
    if (p.currency !== 'OMR') return { ...row, outcome: 'SKIPPED', reason: `Currency ${p.currency} is not supported yet` };
    if (!supplier) return { ...row, outcome: 'UNKNOWN_SUPPLIER', reason: cr ? `No supplier with CR ${cr} on Raseed – invite them` : `Supplier ${p.supplierId} is not mapped to a CR number` };
    if (!members.has(supplier.id)) return { ...row, outcome: 'NOT_ONBOARDED', reason: `${supplier.name} is not in any of your programmes – onboard them first` };
    const fp = L.fingerprint({ supplierCr: supplier.cr_number, buyerCr: anchor.cr_number, buyerName: anchor.name, invoiceNo: p.invoiceNo, amount: p.amount });
    if (db.one('SELECT 1 AS x FROM invoices WHERE fingerprint = ?', fp)) return { ...row, outcome: 'DUPLICATE', reason: 'Already on Raseed' };
    return { ...row, outcome: 'READY', supplierCompanyId: supplier.id, reason: 'Ready to publish to the supplier' };
  });
}

async function erpPreview(user, body) {
  const anchor = L.getCompany(user.company_id);
  const loaded = await loadPayables(user, body);
  const rows = classify(anchor, loaded.conn, loaded.payables);
  return { source: body.source, live: loaded.live, mapping: loaded.mapping, mappedBy: loaded.mappedBy, missing: loaded.missing || [], headers: loaded.headers || null, rows, summary: summarize(rows) };
}

function summarize(rows) {
  const s = {};
  for (const r of rows) { s[r.outcome] = (s[r.outcome] || 0) + 1; }
  s.readyAmount = rows.filter((r) => r.outcome === 'READY').reduce((a, r) => a + r.amount, 0);
  return s;
}

async function erpImport(user, body) {
  const anchor = L.getCompany(user.company_id);
  const loaded = await loadPayables(user, body);
  const rows = classify(anchor, loaded.conn, loaded.payables);
  const created = [];
  for (const r of rows.filter((x) => x.outcome === 'READY')) {
    const inv = L.createInvoice(user, {
      supplierCompanyId: r.supplierCompanyId, buyerName: anchor.name, buyerCr: anchor.cr_number, buyerRating: 'A',
      invoiceNo: r.invoiceNo, amount: r.amount, issueDate: r.issueDate, dueDate: r.dueDate, source: 'ANCHOR', confirmed: true,
    });
    if (r.erpRef) db.run('UPDATE invoices SET erp_ref = ? WHERE id = ?', r.erpRef, inv.id);
    created.push(inv.id);
    r.outcome = 'IMPORTED';
  }
  const result = { source: body.source, live: loaded.live, imported: created.length, summary: summarize(rows) };
  recordRun(loaded.conn.id, result);
  db.audit({ user, action: 'ERP_SYNC', entity: 'company', entityId: anchor.id, details: result });
  return { ...result, rows };
}

function setSupplierMap(user, source, supplierMap) {
  if (!['SAP', 'CSV'].includes(source)) throw L.bad('Source must be SAP or CSV');
  const clean = {};
  for (const [k, v] of Object.entries(supplierMap || {})) {
    if (String(k).trim() && /^\d{7}$/.test(String(v).trim())) clean[String(k).trim().slice(0, 40)] = String(v).trim();
  }
  const conn = getConnector('company', user.company_id, source);
  const cfg = { ...((conn && conn.config) || {}), supplierMap: clean };
  db.audit({ user, action: 'ERP_SUPPLIER_MAP_UPDATED', entity: 'company', entityId: user.company_id, details: { source, entries: Object.keys(clean).length } });
  return upsertConnector('company', user.company_id, source, cfg);
}

// ------------------------------------------------------------------ bank LMS
async function bookInLms(user, facilityId) {
  const f = L.getFacility(facilityId);
  const bank = L.getBank(f.bank_id);
  const { accountNo, mode } = await lms.pushFacility(bank, f);
  db.run("UPDATE facilities SET lms_account_no = ?, lms_synced_at = datetime('now') WHERE id = ?", accountNo, f.id);
  db.audit({ user, bankId: bank.id, action: 'LMS_BOOKED', entity: 'facility', entityId: f.id, details: { accountNo, mode } });
  return L.getFacility(f.id);
}

async function syncLms(user, bankId, today) {
  const bank = L.getBank(bankId);
  const active = L.listFacilities({ bankId }).filter((f) => f.status !== 'CLOSED');
  let booked = 0;
  for (const f of active.filter((x) => !x.lms_account_no)) { await bookInLms(user, f.id); booked++; }
  const fresh = L.listFacilities({ bankId }).filter((f) => f.status !== 'CLOSED')
    .map((f) => ({ ...f, profile: (db.one('SELECT profile FROM companies WHERE id = ?', f.company_id) || {}).profile }));
  const events = (await lms.fetchRepayments(bank, fresh, today)).sort((a, b) => a.paidAt.localeCompare(b.paidAt));
  let applied = 0, amount = 0;
  const errors = [];
  for (const e of events) {
    try { L.recordRepayment(user, e.facilityId, { amount: e.amount, paidAt: e.paidAt, reference: e.reference }); applied++; amount += e.amount; }
    catch (err) { errors.push({ facilityId: e.facilityId, error: err.message }); }
  }
  db.run("UPDATE facilities SET lms_synced_at = datetime('now') WHERE bank_id = ? AND lms_account_no IS NOT NULL", bankId);
  const after = L.listFacilities({ bankId });
  const result = {
    mode: ((bank.config.integrations || {}).lms || {}).mode === 'live' ? 'live' : 'sandbox',
    facilitiesBooked: booked, repaymentsApplied: applied, amountApplied: Math.round(amount * 1000) / 1000, errors,
    overdue: after.filter((f) => f.status === 'OVERDUE').map((f) => ({ ref: f.ref, company: f.companyName, dpd: f.dpd })),
  };
  const conn = getConnector('bank', bankId, 'LMS') || upsertConnector('bank', bankId, 'LMS', {});
  recordRun(conn.id, result);
  db.audit({ user, bankId, action: 'LMS_SYNC', entity: 'bank', entityId: bankId, details: { applied, booked, overdue: result.overdue.length } });
  return result;
}

module.exports = { getConnector, upsertConnector, verifyFawtara, erpPreview, erpImport, setSupplierMap, bookInLms, syncLms };
