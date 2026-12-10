'use strict';
const crypto = require('crypto');
const db = require('../db');
const engine = require('../scoring/engine');
const { BY_CODE, PRODUCTS, DATA_SOURCES } = require('../scoring/products');
const integrations = require('./integrations');

class ApiError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
const bad = (msg, details) => new ApiError(400, msg, details);
const notFound = (what) => new ApiError(404, `${what} not found`);
const forbidden = (msg = 'Not permitted') => new ApiError(403, msg);

const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const today = () => new Date().toISOString().slice(0, 10);
const addMonths = (dateStr, n) => {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);

// ---------------------------------------------------------------- loaders
function getBank(id) {
  const b = db.one('SELECT * FROM banks WHERE id = ?', id);
  if (!b) throw notFound('Bank');
  return { ...b, config: db.parse(b.config) };
}
function listBanks() {
  return db.all('SELECT * FROM banks ORDER BY name').map((b) => ({ ...b, config: db.parse(b.config) }));
}
function getCompany(id) {
  const c = db.one('SELECT * FROM companies WHERE id = ?', id);
  if (!c) throw notFound('Company');
  return c;
}
function loadData(companyId) {
  const rows = db.all("SELECT type, payload FROM data_sources WHERE company_id = ? AND status = 'CONNECTED'", companyId);
  return Object.fromEntries(rows.map((r) => [r.type, db.parse(r.payload)]));
}
function listSources(companyId) {
  const rows = db.all('SELECT type, status, provider, consent_ref, fetched_at FROM data_sources WHERE company_id = ?', companyId);
  const byType = Object.fromEntries(rows.map((r) => [r.type, r]));
  return Object.entries(DATA_SOURCES).map(([type, meta]) => ({
    type, label: meta.label, provider: meta.provider,
    status: byType[type] ? byType[type].status : 'NOT_CONNECTED',
    consentRef: byType[type] ? byType[type].consent_ref : null,
    fetchedAt: byType[type] ? byType[type].fetched_at : null,
  }));
}
function getSourcePayload(companyId, type) {
  const r = db.one('SELECT payload FROM data_sources WHERE company_id = ? AND type = ?', companyId, type);
  return r ? db.parse(r.payload) : null;
}

function connectSource(user, companyId, type, now = new Date()) {
  if (!DATA_SOURCES[type]) throw bad(`Unknown data source ${type}`);
  const company = getCompany(companyId);
  const payload = integrations.fetchSource(type, company, now);
  const consentRef = 'CNS-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  db.run(
    `INSERT INTO data_sources (company_id, type, status, provider, consent_ref, payload, fetched_at)
     VALUES (?,?,?,?,?,?,datetime('now'))
     ON CONFLICT(company_id, type) DO UPDATE SET status=excluded.status, provider=excluded.provider,
       consent_ref=excluded.consent_ref, payload=excluded.payload, fetched_at=excluded.fetched_at`,
    companyId, type, 'CONNECTED', payload.provider, consentRef, JSON.stringify(payload)
  );
  db.audit({ user, action: 'DATA_SOURCE_CONNECTED', entity: 'company', entityId: companyId, details: { type, consentRef } });
  return listSources(companyId).find((s) => s.type === type);
}

function behaviourHistory(companyId) {
  const facs = db.all('SELECT schedule FROM facilities WHERE company_id = ?', companyId);
  if (!facs.length) return null;
  let paid = 0, late = 0;
  for (const f of facs) {
    for (const e of db.parse(f.schedule, [])) {
      if (e.paid >= e.total - 0.001) { if (e.paidLate) late++; else paid++; }
      else if (e.dueDate < today()) late++;
    }
  }
  return { facilities: facs.length, instalmentsPaid: paid, latePayments: late };
}

function getProgram(id) {
  const p = db.one(
    `SELECT p.*, c.name AS anchor_name, c.anchor_rating, c.cr_number AS anchor_cr
     FROM programs p JOIN companies c ON c.id = p.anchor_company_id WHERE p.id = ?`, id);
  if (!p) throw notFound('Programme');
  return withUtilisation(p);
}
function withUtilisation(p) {
  const used = db.one(
    `SELECT COALESCE(SUM(f.principal * f.outstanding / f.total_repayable),0) AS used
     FROM facilities f JOIN applications a ON a.id = f.application_id
     WHERE a.program_id = ? AND f.status != 'CLOSED'`, p.id).used;
  const members = db.parse(p.members, []);
  return { ...p, members, utilised: round(used, 0), remaining: Math.max(0, round(p.program_limit - used, 0)) };
}
function listPrograms({ bankId, anchorId, memberId } = {}) {
  let rows = db.all(
    `SELECT p.*, c.name AS anchor_name, c.anchor_rating, c.cr_number AS anchor_cr, b.name AS bank_name
     FROM programs p JOIN companies c ON c.id = p.anchor_company_id JOIN banks b ON b.id = p.bank_id
     ORDER BY p.id`).map(withUtilisation);
  if (bankId) rows = rows.filter((p) => p.bank_id === bankId);
  if (anchorId) rows = rows.filter((p) => p.anchor_company_id === anchorId);
  if (memberId) rows = rows.filter((p) => p.members.includes(memberId));
  return rows.map((p) => ({ ...p, memberCompanies: p.members.map((id) => db.one('SELECT id, name, cr_number, sector FROM companies WHERE id = ?', id)).filter(Boolean) }));
}

// ---------------------------------------------------------------- invoices & registry
function fingerprint({ supplierCr, buyerCr, buyerName, invoiceNo, amount }) {
  const norm = (s) => String(s || '').trim().toUpperCase().replace(/\s+/g, ' ');
  const buyerKey = buyerCr ? norm(buyerCr) : norm(buyerName).replace(/[^A-Z0-9]/g, '');
  return crypto.createHash('sha256')
    .update([norm(supplierCr), buyerKey, norm(invoiceNo).replace(/[^A-Z0-9]/g, ''), Number(amount).toFixed(3)].join('|'))
    .digest('hex');
}

function createInvoice(user, { supplierCompanyId, buyerName, buyerCr, buyerRating, invoiceNo, amount, issueDate, dueDate, source = 'SME', confirmed = false, einvoiceUuid = null }) {
  const supplier = getCompany(supplierCompanyId);
  if (!buyerName || !invoiceNo) throw bad('Buyer name and invoice number are required');
  amount = Number(amount);
  if (!(amount > 0)) throw bad('Invoice amount must be positive');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate || '')) throw bad('Dates must be YYYY-MM-DD');
  if (dueDate <= issueDate) throw bad('Due date must be after issue date');
  const buyer = buyerCr ? db.one('SELECT * FROM companies WHERE cr_number = ?', buyerCr) : null;
  const rating = buyerRating || (buyer && buyer.anchor_rating ? 'A' : 'B');
  const fp = fingerprint({ supplierCr: supplier.cr_number, buyerCr, buyerName, invoiceNo, amount });
  const r = db.run(
    `INSERT INTO invoices (supplier_company_id, buyer_company_id, buyer_name, buyer_cr, buyer_rating, invoice_no, amount, issue_date, due_date, status, confirmed_by_buyer, source, fingerprint)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    supplier.id, buyer ? buyer.id : null, buyerName, buyerCr || null, rating, invoiceNo, amount, issueDate, dueDate,
    confirmed ? 'CONFIRMED' : 'OPEN', confirmed ? 1 : 0, source, fp
  );
  const uuid = String(einvoiceUuid || '').trim().toLowerCase();
  if (uuid) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid)) throw bad('E-invoice UUID must be 36 characters (8-4-4-4-12)');
    db.run('UPDATE invoices SET einvoice_uuid = ? WHERE id = ?', uuid, r.lastInsertRowid);
  }
  db.audit({ user, action: 'INVOICE_CREATED', entity: 'invoice', entityId: r.lastInsertRowid, details: { invoiceNo, amount, source } });
  return getInvoice(r.lastInsertRowid);
}

function getInvoice(id) {
  const inv = db.one('SELECT * FROM invoices WHERE id = ?', id);
  if (!inv) throw notFound('Invoice');
  const reg = db.one('SELECT * FROM registry WHERE fingerprint = ?', inv.fingerprint);
  return { ...inv, registry: reg ? { status: reg.status, bankId: reg.bank_id, applicationId: reg.application_id, sameInvoice: reg.invoice_id === inv.id } : null };
}

function listInvoices(where, ...params) {
  return db.all(`SELECT id FROM invoices WHERE ${where} ORDER BY due_date`, ...params).map((r) => getInvoice(r.id));
}

/** Returns invoices whose fingerprint is already locked by a *different* application. */
function registryConflicts(invoices, applicationId) {
  const out = [];
  for (const inv of invoices) {
    const reg = db.one("SELECT * FROM registry WHERE fingerprint = ? AND status IN ('PENDING','FINANCED')", inv.fingerprint);
    if (reg && reg.application_id !== applicationId) out.push({ invoiceId: inv.id, invoiceNo: inv.invoice_no, lockedBy: reg.bank_id, applicationId: reg.application_id, status: reg.status });
  }
  return out;
}

function lockInvoices(app, invoices) {
  for (const inv of invoices) {
    db.run(
      `INSERT INTO registry (fingerprint, invoice_id, bank_id, application_id, status) VALUES (?,?,?,?, 'PENDING')
       ON CONFLICT(fingerprint) DO UPDATE SET invoice_id=excluded.invoice_id, bank_id=excluded.bank_id,
         application_id=excluded.application_id, status='PENDING', registered_at=datetime('now')
       WHERE registry.status NOT IN ('PENDING','FINANCED')`,
      inv.fingerprint, inv.id, app.bank_id, app.id
    );
    db.run("UPDATE invoices SET status = 'IN_FINANCING' WHERE id = ?", inv.id);
  }
}
function releaseInvoices(app) {
  for (const id of db.parse(app.invoice_ids, [])) {
    const inv = db.one('SELECT * FROM invoices WHERE id = ?', id);
    if (!inv) continue;
    db.run("UPDATE registry SET status = 'RELEASED' WHERE fingerprint = ? AND application_id = ?", inv.fingerprint, app.id);
    db.run("UPDATE invoices SET status = CASE WHEN confirmed_by_buyer = 1 THEN 'CONFIRMED' ELSE 'OPEN' END WHERE id = ? AND status = 'IN_FINANCING'", id);
  }
}

// ---------------------------------------------------------------- scoring
function runScoring({ company, bank, productCode, amount, tenorMonths, structure, contractValue, programId, invoiceIds = [], applicationId = null }) {
  const program = programId ? getProgram(programId) : null;
  const invoices = invoiceIds.map((id) => db.one('SELECT * FROM invoices WHERE id = ?', id)).filter(Boolean);
  const dups = registryConflicts(invoices, applicationId);
  return engine.score({
    company,
    data: loadData(company.id),
    history: behaviourHistory(company.id),
    bank,
    application: { productCode, amount, tenorMonths, structure, contractValue },
    program,
    invoices: invoices.filter((i) => !dups.find((d) => d.invoiceId === i.id)),
    duplicateInvoices: dups,
  });
}

// ---------------------------------------------------------------- applications
function nextRef(prefix, table) {
  const n = db.one(`SELECT COUNT(*) AS n FROM ${table}`).n + 1;
  return `${prefix}-${new Date().getFullYear()}-${String(n).padStart(5, '0')}`;
}

function validateApplication(company, bank, body) {
  const product = BY_CODE[body.productCode];
  if (!product) throw bad('Unknown product');
  const bp = bank.config.products[product.code];
  if (!bp || !bp.enabled) throw bad(`${product.name} is not offered by ${bank.name}`);
  const amount = Number(body.amount);
  const tenor = Number(body.tenorMonths);
  if (!(amount > 0)) throw bad('Amount must be positive');
  if (amount < bp.minAmount || amount > bp.maxAmount) throw bad(`Amount must be between OMR ${bp.minAmount.toLocaleString()} and OMR ${bp.maxAmount.toLocaleString()}`);
  if (!Number.isInteger(tenor) || tenor < bp.minTenor || tenor > bp.maxTenor) throw bad(`Tenor must be ${bp.minTenor}–${bp.maxTenor} months`);
  const structure = body.structure === 'ISLAMIC' ? 'ISLAMIC' : 'CONVENTIONAL';
  if (structure === 'CONVENTIONAL' && bank.is_islamic) throw bad(`${bank.name} offers Shari'a-compliant structures only`);
  const invoiceIds = Array.isArray(body.invoiceIds) ? body.invoiceIds.map(Number) : [];
  let programId = body.programId ? Number(body.programId) : null;
  if (product.requiresProgram) {
    if (!programId) throw bad('A supply-chain programme must be selected');
    const p = getProgram(programId);
    if (p.bank_id !== bank.id || p.type !== product.code) throw bad('Programme does not match bank / product');
    if (!p.members.includes(company.id)) throw bad('Company is not an onboarded member of this programme');
  } else programId = null;
  if (product.requiresInvoices) {
    if (!invoiceIds.length) throw bad('Select at least one invoice');
    for (const id of invoiceIds) {
      const inv = db.one('SELECT * FROM invoices WHERE id = ?', id);
      if (!inv || inv.supplier_company_id !== company.id) throw bad(`Invoice ${id} not found`);
      if (!['OPEN', 'CONFIRMED'].includes(inv.status)) throw bad(`Invoice ${inv.invoice_no} is not available (${inv.status})`);
      if (product.code === 'REVERSE_FACTORING') {
        const p = getProgram(programId);
        if (!inv.confirmed_by_buyer || inv.buyer_company_id !== p.anchor_company_id) throw bad(`Invoice ${inv.invoice_no} is not confirmed by the programme anchor`);
      }
    }
    const total = invoiceIds.reduce((s, id) => s + db.one('SELECT amount FROM invoices WHERE id = ?', id).amount, 0);
    if (amount > total) throw bad(`Amount cannot exceed total invoice value (OMR ${total.toLocaleString()})`);
  }
  const contractValue = body.contractValue ? Number(body.contractValue) : null;
  if (product.requiresContract && !(contractValue > 0)) throw bad('Contract / LPO value is required');
  return { product, amount, tenor, structure, invoiceIds, programId, contractValue, purpose: String(body.purpose || '').slice(0, 500) };
}

function createApplication(user, body) {
  const company = getCompany(user.company_id);
  const bank = getBank(body.bankId);
  const v = validateApplication(company, bank, body);
  const ref = nextRef('APP', 'applications');
  const r = db.run(
    `INSERT INTO applications (ref, company_id, bank_id, product_code, structure, amount, tenor_months, purpose, contract_value, program_id, invoice_ids, status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?, 'DRAFT')`,
    ref, company.id, bank.id, v.product.code, v.structure, v.amount, v.tenor, v.purpose, v.contractValue, v.programId, JSON.stringify(v.invoiceIds)
  );
  db.audit({ user, bankId: bank.id, action: 'APPLICATION_CREATED', entity: 'application', entityId: r.lastInsertRowid, details: { ref, product: v.product.code, amount: v.amount } });
  if (body.submit) return submitApplication(user, r.lastInsertRowid, body.now);
  return getApplication(r.lastInsertRowid);
}

function submitApplication(user, id, now) {
  const app = db.one('SELECT * FROM applications WHERE id = ?', id);
  if (!app) throw notFound('Application');
  if (user.role === 'SME' && app.company_id !== user.company_id) throw forbidden();
  if (!['DRAFT', 'INFO_REQUESTED'].includes(app.status)) throw bad(`Cannot submit an application in status ${app.status}`);
  const company = getCompany(app.company_id);
  const bank = getBank(app.bank_id);
  const product = BY_CODE[app.product_code];
  const data = loadData(company.id);
  const missing = product.requiredData.filter((t) => !data[t]);
  if (missing.length) throw bad(`Connect required data sources first: ${missing.join(', ')}`, { missing });

  return db.tx(() => {
    const invoiceIds = db.parse(app.invoice_ids, []);
    const result = runScoring({
      company, bank, productCode: app.product_code, amount: app.amount, tenorMonths: app.tenor_months,
      structure: app.structure, contractValue: app.contract_value, programId: app.program_id, invoiceIds, applicationId: app.id,
    });
    const invoices = invoiceIds.map((i) => db.one('SELECT * FROM invoices WHERE id = ?', i));
    const conflicts = registryConflicts(invoices, app.id);
    if (!conflicts.length) lockInvoices(app, invoices);

    const policy = bank.config.policy;
    const stp = result.recommendation === 'APPROVE' && policy.autoApproveGrades.includes(result.grade) && app.amount <= policy.autoApproveMaxAmount;
    const ts = now || new Date().toISOString().replace('T', ' ').slice(0, 19);
    let status = 'UNDER_REVIEW';
    let offer = null, decision = null;
    if (stp) {
      status = 'APPROVED';
      offer = buildOffer(app, bank, result, { amount: app.amount, tenorMonths: app.tenor_months, rate: result.pricing.rate });
      decision = { action: 'APPROVE', by: 'Auto-decision engine (STP)', at: ts, comment: `Straight-through approval: grade ${result.grade}, no policy flags, amount within auto-approval mandate.` };
    }
    db.run(
      `UPDATE applications SET status=?, score=?, grade=?, recommendation=?, score_json=?, offer_json=?, decision_json=?, stp=?,
        submitted_at=?, decided_at=?, updated_at=? WHERE id=?`,
      status, result.score, result.grade, result.recommendation, JSON.stringify(result), offer && JSON.stringify(offer),
      decision && JSON.stringify(decision), stp ? 1 : 0, ts, stp ? ts : null, ts, app.id
    );
    db.audit({ user, bankId: app.bank_id, action: 'APPLICATION_SUBMITTED', entity: 'application', entityId: app.id, details: { score: result.score, grade: result.grade, recommendation: result.recommendation, stp } });
    if (stp) db.audit({ user: null, bankId: app.bank_id, action: 'AUTO_APPROVED', entity: 'application', entityId: app.id, details: { amount: app.amount } });
    return getApplication(app.id);
  });
}

function buildOffer(app, bank, result, { amount, tenorMonths, rate, conditions = [] }) {
  const product = BY_CODE[app.product_code];
  const bp = bank.config.products[product.code];
  const fee = round((amount * bp.processingFeePct) / 100, 3);
  let instalment = null, totalRepayable;
  if (product.repayment === 'AMORTISING') {
    instalment = engine.annuity(amount, rate, tenorMonths);
    totalRepayable = instalment * tenorMonths;
  } else if (product.repayment === 'REVOLVING') {
    instalment = (amount * rate) / 100 / 12;
    totalRepayable = amount + instalment * tenorMonths;
  } else {
    totalRepayable = amount * (1 + (rate / 100) * (tenorMonths / 12));
    if (product.repayment === 'SALES_SPLIT') instalment = totalRepayable / tenorMonths;
  }
  const islamic = app.structure === 'ISLAMIC';
  const std = [
    'Satisfactory KYC/KYB and AML screening',
    product.requiresInvoices ? 'Assignment of invoice proceeds to the bank collection account' : null,
    product.code === 'TERM_LOAN' ? 'Personal guarantee of principal shareholder' : null,
    product.code === 'POS_MCA' ? 'Card settlements routed through bank merchant account' : null,
    product.code === 'LPO_FIN' ? 'Assignment of contract proceeds' : null,
  ].filter(Boolean);
  return {
    amount: round(amount, 3),
    tenorMonths,
    rate: round(rate, 2),
    rateLabel: islamic ? 'Profit rate p.a.' : 'Interest rate p.a.',
    structure: app.structure,
    islamicStructure: islamic ? product.islamicStructure : null,
    repayment: product.repayment,
    instalment: instalment === null ? null : round(instalment, 3),
    totalRepayable: round(totalRepayable, 3),
    processingFee: fee,
    conditions: [...std, ...conditions],
    validUntil: addMonths(today(), 1),
    grade: result.grade,
  };
}

function decide(user, id, body) {
  const app = db.one('SELECT * FROM applications WHERE id = ?', id);
  if (!app) throw notFound('Application');
  if (app.bank_id !== user.bank_id) throw forbidden();
  if (!['UNDER_REVIEW', 'INFO_REQUESTED'].includes(app.status)) throw bad(`Cannot decide an application in status ${app.status}`);
  const action = body.action;
  const comment = String(body.comment || '').slice(0, 1000);
  const bank = getBank(app.bank_id);
  const result = db.parse(app.score_json);
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const decision = { action, by: user.name, at: ts, comment };
  let status, offer = null;
  if (action === 'APPROVE' || action === 'COUNTER') {
    const amount = action === 'COUNTER' ? Number(body.amount) : app.amount;
    const tenor = body.tenorMonths ? Number(body.tenorMonths) : app.tenor_months;
    const rate = body.rate !== undefined && body.rate !== '' ? Number(body.rate) : result.pricing.rate;
    if (!(amount > 0)) throw bad('Approved amount must be positive');
    if (amount > app.amount && action === 'COUNTER') throw bad('Counter-offer cannot exceed requested amount');
    if (!(rate > 0 && rate < 40)) throw bad('Rate looks invalid');
    const conditions = Array.isArray(body.conditions) ? body.conditions.filter(Boolean) : [];
    offer = buildOffer(app, bank, result, { amount, tenorMonths: tenor, rate, conditions });
    status = 'APPROVED';
    decision.overrideOfModel = result.recommendation !== 'APPROVE';
    if (decision.overrideOfModel && !comment) throw bad('A justification comment is required when overriding the model recommendation');
  } else if (action === 'DECLINE') {
    if (!comment) throw bad('A reason is required to decline');
    status = 'DECLINED';
    decision.overrideOfModel = result.recommendation === 'APPROVE';
  } else if (action === 'REQUEST_INFO') {
    if (!comment) throw bad('Describe the information required');
    status = 'INFO_REQUESTED';
  } else throw bad('Invalid action');

  db.tx(() => {
    db.run('UPDATE applications SET status=?, offer_json=?, decision_json=?, decided_at=?, updated_at=? WHERE id=?',
      status, offer && JSON.stringify(offer), JSON.stringify(decision), status === 'INFO_REQUESTED' ? null : ts, ts, id);
    if (status === 'DECLINED') releaseInvoices(app);
    db.audit({ user, action: 'DECISION_' + action, entity: 'application', entityId: id, details: { comment, offer, override: decision.overrideOfModel } });
  });
  return getApplication(id);
}

function rescore(user, id) {
  const app = db.one('SELECT * FROM applications WHERE id = ?', id);
  if (!app) throw notFound('Application');
  if (user.role !== 'PLATFORM_ADMIN' && app.bank_id !== user.bank_id) throw forbidden();
  if (!['UNDER_REVIEW', 'INFO_REQUESTED'].includes(app.status)) throw bad('Only pending applications can be re-scored');
  const result = runScoring({
    company: getCompany(app.company_id), bank: getBank(app.bank_id), productCode: app.product_code, amount: app.amount,
    tenorMonths: app.tenor_months, structure: app.structure, contractValue: app.contract_value, programId: app.program_id,
    invoiceIds: db.parse(app.invoice_ids, []), applicationId: app.id,
  });
  db.run("UPDATE applications SET score=?, grade=?, recommendation=?, score_json=?, updated_at=datetime('now') WHERE id=?",
    result.score, result.grade, result.recommendation, JSON.stringify(result), id);
  db.audit({ user, action: 'RESCORED', entity: 'application', entityId: id, details: { score: result.score, grade: result.grade } });
  return getApplication(id);
}

function acceptOffer(user, id) {
  const app = db.one('SELECT * FROM applications WHERE id = ?', id);
  if (!app || app.company_id !== user.company_id) throw notFound('Application');
  if (app.status !== 'APPROVED') throw bad('No open offer to accept');
  const offer = db.parse(app.offer_json);
  if (offer.validUntil < today()) throw bad('Offer has expired');
  db.run("UPDATE applications SET status='OFFER_ACCEPTED', updated_at=datetime('now') WHERE id=?", id);
  db.audit({ user, bankId: app.bank_id, action: 'OFFER_ACCEPTED', entity: 'application', entityId: id, details: { amount: offer.amount } });
  return getApplication(id);
}

function withdraw(user, id) {
  const app = db.one('SELECT * FROM applications WHERE id = ?', id);
  if (!app || app.company_id !== user.company_id) throw notFound('Application');
  if (!['DRAFT', 'UNDER_REVIEW', 'INFO_REQUESTED', 'APPROVED'].includes(app.status)) throw bad(`Cannot withdraw in status ${app.status}`);
  db.tx(() => {
    db.run("UPDATE applications SET status='WITHDRAWN', updated_at=datetime('now') WHERE id=?", id);
    releaseInvoices(app);
    db.audit({ user, bankId: app.bank_id, action: 'APPLICATION_WITHDRAWN', entity: 'application', entityId: id });
  });
  return getApplication(id);
}

// ---------------------------------------------------------------- facilities
function buildSchedule(product, principal, rate, tenor, start) {
  const out = [];
  if (product.repayment === 'AMORTISING') {
    const inst = engine.annuity(principal, rate, tenor);
    let bal = principal;
    for (let i = 1; i <= tenor; i++) {
      const interest = (bal * rate) / 100 / 12;
      const p = i === tenor ? bal : inst - interest;
      bal -= p;
      out.push({ no: i, dueDate: addMonths(start, i), principal: round(p), profit: round(interest), total: round(p + interest), paid: 0 });
    }
  } else if (product.repayment === 'REVOLVING') {
    const interest = (principal * rate) / 100 / 12;
    for (let i = 1; i <= tenor; i++) {
      const p = i === tenor ? principal : 0;
      out.push({ no: i, dueDate: addMonths(start, i), principal: round(p), profit: round(interest), total: round(p + interest), paid: 0 });
    }
  } else if (product.repayment === 'SALES_SPLIT') {
    const total = principal * (1 + (rate / 100) * (tenor / 12));
    for (let i = 1; i <= tenor; i++) {
      out.push({ no: i, dueDate: addMonths(start, i), principal: round(principal / tenor), profit: round((total - principal) / tenor), total: round(total / tenor), paid: 0 });
    }
  } else {
    const profit = principal * (rate / 100) * (tenor / 12);
    out.push({ no: 1, dueDate: addMonths(start, tenor), principal: round(principal), profit: round(profit), total: round(principal + profit), paid: 0 });
  }
  return out;
}

function disburse(user, id, { at } = {}) {
  const app = db.one('SELECT * FROM applications WHERE id = ?', id);
  if (!app) throw notFound('Application');
  if (user && user.role !== 'PLATFORM_ADMIN' && app.bank_id !== user.bank_id) throw forbidden();
  if (app.status !== 'OFFER_ACCEPTED') throw bad('Offer must be accepted by the customer before disbursement');
  const offer = db.parse(app.offer_json);
  const result = db.parse(app.score_json);
  const product = BY_CODE[app.product_code];
  const start = at || today();
  const schedule = buildSchedule(product, offer.amount, offer.rate, offer.tenorMonths, start);
  const total = schedule.reduce((s, e) => s + e.total, 0);
  return db.tx(() => {
    const ref = nextRef('FAC', 'facilities');
    const r = db.run(
      `INSERT INTO facilities (ref, application_id, bank_id, company_id, product_code, structure, principal, rate, tenor_months, grade, pd, lgd, disbursed_at, maturity_date, outstanding, total_repayable, schedule)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ref, app.id, app.bank_id, app.company_id, app.product_code, app.structure, offer.amount, offer.rate, offer.tenorMonths,
      result.grade, result.pd, result.lgd, start, schedule[schedule.length - 1].dueDate, round(total), round(total), JSON.stringify(schedule)
    );
    db.run("UPDATE applications SET status='DISBURSED', updated_at=datetime('now') WHERE id=?", id);
    for (const invId of db.parse(app.invoice_ids, [])) {
      const inv = db.one('SELECT * FROM invoices WHERE id = ?', invId);
      db.run("UPDATE registry SET status='FINANCED' WHERE fingerprint = ? AND application_id = ?", inv.fingerprint, app.id);
      db.run("UPDATE invoices SET status='FINANCED' WHERE id = ?", invId);
    }
    db.audit({ user, bankId: app.bank_id, action: 'DISBURSED', entity: 'facility', entityId: r.lastInsertRowid, details: { ref, amount: offer.amount, application: app.ref } });
    return getFacility(r.lastInsertRowid);
  });
}

function facilityView(f) {
  const schedule = db.parse(f.schedule, []);
  const t = today();
  const overdue = schedule.filter((e) => e.dueDate < t && e.paid < e.total - 0.001);
  const dpd = overdue.length ? daysBetween(overdue[0].dueDate, t) : 0;
  const principalOutstanding = schedule.reduce((s, e) => s + e.principal * (1 - Math.min(1, e.paid / e.total)), 0);
  const status = f.status === 'CLOSED' ? 'CLOSED' : overdue.length ? 'OVERDUE' : 'ACTIVE';
  const next = schedule.find((e) => e.paid < e.total - 0.001);
  const company = db.one('SELECT name, cr_number FROM companies WHERE id = ?', f.company_id);
  const bank = db.one('SELECT name FROM banks WHERE id = ?', f.bank_id);
  return {
    ...f, schedule, status, dpd, principalOutstanding: round(principalOutstanding),
    nextDue: next ? { dueDate: next.dueDate, amount: round(next.total - next.paid) } : null,
    productName: BY_CODE[f.product_code].name, companyName: company.name, crNumber: company.cr_number, bankName: bank.name,
    expectedLoss: round(principalOutstanding * (f.pd || 0) * (f.lgd || 0.45)),
  };
}

function getFacility(id) {
  const f = db.one('SELECT * FROM facilities WHERE id = ?', id);
  if (!f) throw notFound('Facility');
  return { ...facilityView(f), repayments: db.all('SELECT * FROM repayments WHERE facility_id = ? ORDER BY paid_at', id) };
}

function listFacilities({ bankId, companyId } = {}) {
  let sql = 'SELECT * FROM facilities WHERE 1=1';
  const p = [];
  if (bankId) { sql += ' AND bank_id = ?'; p.push(bankId); }
  if (companyId) { sql += ' AND company_id = ?'; p.push(companyId); }
  return db.all(sql + ' ORDER BY disbursed_at DESC', ...p).map(facilityView);
}

function recordRepayment(user, id, { amount, paidAt, reference }) {
  const f = db.one('SELECT * FROM facilities WHERE id = ?', id);
  if (!f) throw notFound('Facility');
  if (user && user.role !== 'PLATFORM_ADMIN' && f.bank_id !== user.bank_id) throw forbidden();
  if (f.status === 'CLOSED') throw bad('Facility is closed');
  amount = Number(amount);
  if (!(amount > 0)) throw bad('Repayment amount must be positive');
  if (amount > f.outstanding + 0.01) throw bad(`Amount exceeds outstanding OMR ${f.outstanding}`);
  const date = paidAt || today();
  const schedule = db.parse(f.schedule, []);
  let left = amount;
  for (const e of schedule) {
    if (left <= 0) break;
    const due = e.total - e.paid;
    if (due <= 0.0005) continue;
    const pay = Math.min(due, left);
    e.paid = round(e.paid + pay);
    left -= pay;
    if (e.paid >= e.total - 0.001 && date > e.dueDate) e.paidLate = true;
  }
  const outstanding = round(Math.max(0, f.outstanding - amount));
  const status = outstanding <= 0.01 ? 'CLOSED' : 'ACTIVE';
  db.tx(() => {
    db.run('INSERT INTO repayments (facility_id, amount, paid_at, reference) VALUES (?,?,?,?)', id, amount, date, reference || null);
    db.run('UPDATE facilities SET schedule=?, outstanding=?, repaid=repaid+?, status=? WHERE id=?', JSON.stringify(schedule), outstanding, amount, status, id);
    if (status === 'CLOSED') {
      const app = db.one('SELECT * FROM applications WHERE id = ?', f.application_id);
      db.run("UPDATE applications SET status='CLOSED', updated_at=datetime('now') WHERE id=?", app.id);
      db.run("UPDATE registry SET status='SETTLED' WHERE application_id = ?", app.id);
      for (const invId of db.parse(app.invoice_ids, [])) db.run("UPDATE invoices SET status='PAID' WHERE id = ?", invId);
    }
    db.audit({ user, bankId: f.bank_id, action: 'REPAYMENT_RECORDED', entity: 'facility', entityId: id, details: { amount, date, outstanding } });
  });
  return getFacility(id);
}

// ---------------------------------------------------------------- views
function getApplication(id) {
  const a = db.one(
    `SELECT a.*, c.name AS company_name, c.cr_number, c.sector, b.name AS bank_name, b.color AS bank_color
     FROM applications a JOIN companies c ON c.id = a.company_id JOIN banks b ON b.id = a.bank_id WHERE a.id = ?`, id);
  if (!a) throw notFound('Application');
  const invoiceIds = db.parse(a.invoice_ids, []);
  const fac = db.one('SELECT id, ref FROM facilities WHERE application_id = ?', id);
  return {
    ...a,
    product: BY_CODE[a.product_code],
    invoice_ids: invoiceIds,
    invoices: invoiceIds.map((i) => { try { return getInvoice(i); } catch { return null; } }).filter(Boolean),
    program: a.program_id ? getProgram(a.program_id) : null,
    scoring: db.parse(a.score_json),
    offer: db.parse(a.offer_json),
    decision: db.parse(a.decision_json),
    aiMemo: db.parse(a.ai_memo),
    facility: fac,
    score_json: undefined, offer_json: undefined, decision_json: undefined, ai_memo: undefined,
  };
}

function listApplications({ bankId, companyId, status } = {}) {
  let sql = `SELECT a.id, a.ref, a.company_id, a.bank_id, a.product_code, a.structure, a.amount, a.tenor_months, a.status, a.score, a.grade,
      a.recommendation, a.stp, a.created_at, a.submitted_at, a.decided_at, a.updated_at, c.name AS company_name, c.cr_number, c.sector, b.name AS bank_name
     FROM applications a JOIN companies c ON c.id = a.company_id JOIN banks b ON b.id = a.bank_id WHERE 1=1`;
  const p = [];
  if (bankId) { sql += ' AND a.bank_id = ?'; p.push(bankId); }
  if (companyId) { sql += ' AND a.company_id = ?'; p.push(companyId); }
  if (status) { sql += ' AND a.status = ?'; p.push(status); }
  if (bankId) sql += " AND a.status != 'DRAFT'";
  return db.all(sql + ' ORDER BY a.updated_at DESC, a.id DESC', ...p).map((r) => ({ ...r, productName: BY_CODE[r.product_code].name }));
}

/** Marketplace pre-qualification across all partner banks & products. */
function eligibility(companyId) {
  const company = getCompany(companyId);
  const data = loadData(companyId);
  const invoices = db.all("SELECT * FROM invoices WHERE supplier_company_id = ? AND status IN ('OPEN','CONFIRMED')", companyId);
  const out = [];
  for (const bank of listBanks()) {
    for (const product of PRODUCTS) {
      const bp = bank.config.products[product.code];
      if (!bp || !bp.enabled) continue;
      const missing = product.requiredData.filter((t) => !data[t]);
      const programs = product.requiresProgram ? listPrograms({ bankId: bank.id, memberId: companyId }).filter((p) => p.type === product.code) : [null];
      if (product.requiresProgram && !programs.length) continue;
      for (const program of programs) {
        const row = {
          bankId: bank.id, bankName: bank.name, bankColor: bank.color, isIslamic: !!bank.is_islamic, productCode: product.code, productName: product.name,
          category: product.category, programId: program ? program.id : null, programName: program ? program.name : null,
          minAmount: bp.minAmount, maxAmount: bp.maxAmount, minTenor: bp.minTenor, maxTenor: bp.maxTenor, missing,
        };
        if (missing.length) { out.push({ ...row, status: 'DATA_NEEDED' }); continue; }
        if (product.requiresContract) { out.push({ ...row, status: 'NEEDS_CONTRACT' }); continue; }
        let invIds = [];
        if (product.code === 'INVOICE_FIN') invIds = invoices.map((i) => i.id);
        if (product.code === 'REVERSE_FACTORING') invIds = invoices.filter((i) => i.confirmed_by_buyer && i.buyer_company_id === program.anchor_company_id).map((i) => i.id);
        if (product.requiresInvoices && !invIds.length) { out.push({ ...row, status: 'NEEDS_INVOICES' }); continue; }
        const r = runScoring({ company, bank, productCode: product.code, amount: null, tenorMonths: bp.minTenor, structure: bank.is_islamic ? 'ISLAMIC' : 'CONVENTIONAL', programId: row.programId, invoiceIds: invIds });
        out.push({
          ...row, status: r.recommendation === 'DECLINE' ? 'NOT_ELIGIBLE' : 'ELIGIBLE', grade: r.grade, score: r.score,
          indicativeLimit: r.limit.recommended, rate: r.pricing.rate, basis: r.limit.basis,
          blockers: r.flags.filter((f) => f.severity === 'HARD').map((f) => f.message),
        });
      }
    }
  }
  return out;
}

function bankDashboard(bankId) {
  const apps = db.all('SELECT * FROM applications WHERE bank_id = ? AND status != ?', bankId, 'DRAFT');
  const facs = listFacilities({ bankId });
  const decided = apps.filter((a) => a.decided_at && ['APPROVED', 'DECLINED', 'OFFER_ACCEPTED', 'DISBURSED', 'CLOSED'].includes(a.status));
  const approved = decided.filter((a) => a.status !== 'DECLINED');
  const tat = decided.map((a) => (new Date(a.decided_at + 'Z') - new Date(a.submitted_at + 'Z')) / 3600000).filter((x) => x >= 0);
  const by = (arr, key, val) => arr.reduce((m, x) => { const k = key(x); m[k] = (m[k] || 0) + val(x); return m; }, {});
  const active = facs.filter((f) => f.status !== 'CLOSED');
  return {
    pipeline: {
      underReview: apps.filter((a) => a.status === 'UNDER_REVIEW').length,
      infoRequested: apps.filter((a) => a.status === 'INFO_REQUESTED').length,
      awaitingAcceptance: apps.filter((a) => a.status === 'APPROVED').length,
      awaitingDisbursement: apps.filter((a) => a.status === 'OFFER_ACCEPTED').length,
      pipelineAmount: round(apps.filter((a) => ['UNDER_REVIEW', 'INFO_REQUESTED', 'APPROVED', 'OFFER_ACCEPTED'].includes(a.status)).reduce((s, a) => s + a.amount, 0), 0),
    },
    totals: {
      applications: apps.length,
      approvalRate: decided.length ? round(approved.length / decided.length, 3) : null,
      stpRate: decided.length ? round(decided.filter((a) => a.stp).length / decided.length, 3) : null,
      avgDecisionHours: tat.length ? round(tat.reduce((s, x) => s + x, 0) / tat.length, 1) : null,
      avgScore: apps.length ? round(apps.reduce((s, a) => s + (a.score || 0), 0) / apps.length, 1) : null,
      disbursed: round(facs.reduce((s, f) => s + f.principal, 0), 0),
      principalOutstanding: round(active.reduce((s, f) => s + f.principalOutstanding, 0), 0),
      activeFacilities: active.length,
      overdueFacilities: facs.filter((f) => f.status === 'OVERDUE').length,
      expectedLoss: round(active.reduce((s, f) => s + f.expectedLoss, 0), 0),
    },
    outstandingByProduct: by(active, (f) => f.productName, (f) => f.principalOutstanding),
    outstandingByGrade: by(active, (f) => f.grade || 'n/a', (f) => f.principalOutstanding),
    applicationsByGrade: by(apps.filter((a) => a.grade), (a) => a.grade, () => 1),
    applicationsByStatus: by(apps, (a) => a.status, () => 1),
  };
}

module.exports = {
  ApiError, bad, notFound, forbidden,
  getBank, listBanks, getCompany, loadData, listSources, getSourcePayload, connectSource,
  getProgram, listPrograms, fingerprint, createInvoice, getInvoice, listInvoices,
  runScoring, createApplication, submitApplication, decide, rescore, acceptOffer, withdraw,
  disburse, getFacility, listFacilities, recordRepayment, getApplication, listApplications,
  eligibility, bankDashboard, behaviourHistory,
};
