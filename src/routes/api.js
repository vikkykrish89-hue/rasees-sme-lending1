'use strict';
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const L = require('../services/lending');
const { PRODUCTS, BY_CODE, DATA_SOURCES, deepMerge } = require('../scoring/products');
const { SECTORS, MODEL_VERSION } = require('../scoring/engine');
const integrations = require('../services/integrations');
const { offerLetterHtml } = require('../services/documents');
const ai = require('../ai');
const docs = require('../ai/documents');
const sales = require('../ai/sales');
const C = require('../services/connectors');
const Anthropic = require('@anthropic-ai/sdk');

const router = express.Router();
const { authenticate, requireRole } = auth;
const wrap = (fn) => (req, res, next) => {
  try {
    const out = fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) { next(e); }
};

// ------------------------------------------------------------------ public
router.get('/health', (req, res) => res.json({ ok: true, model: MODEL_VERSION }));

router.post('/auth/login', wrap((req) => {
  const { email, password } = req.body || {};
  const u = db.one('SELECT * FROM users WHERE email = ?', String(email || '').toLowerCase().trim());
  if (!u || !auth.verifyPassword(String(password || ''), u.password_hash)) throw new L.ApiError(401, 'Invalid email or password');
  db.audit({ user: u, action: 'LOGIN', entity: 'user', entityId: u.id });
  return { token: auth.sign({ uid: u.id }), user: auth.publicUser(u) };
}));

router.post('/auth/register', wrap((req) => {
  const b = req.body || {};
  const required = ['companyName', 'crNumber', 'sector', 'establishedYear', 'name', 'email', 'password'];
  const missing = required.filter((k) => !b[k]);
  if (missing.length) throw L.bad(`Missing fields: ${missing.join(', ')}`);
  const cr = integrations.lookupCr(b.crNumber);
  if (!cr.valid) throw L.bad(cr.reason);
  if (!SECTORS.includes(b.sector)) throw L.bad('Unknown sector');
  const year = Number(b.establishedYear);
  if (!(year > 1950 && year <= new Date().getFullYear())) throw L.bad('Invalid establishment year');
  if (String(b.password).length < 8) throw L.bad('Password must be at least 8 characters');
  const email = String(b.email).toLowerCase().trim();
  if (db.one('SELECT 1 AS x FROM users WHERE email = ?', email)) throw L.bad('Email already registered');
  if (db.one('SELECT 1 AS x FROM companies WHERE cr_number = ?', b.crNumber)) throw L.bad('Company already registered');
  const user = db.tx(() => {
    const ownerScore = 600 + (Number(String(b.crNumber).slice(-3)) % 160);
    const c = db.run(
      'INSERT INTO companies (cr_number, name, sector, legal_form, established_year, employees, city, riyada_card, owner_name, owner_bureau_score) VALUES (?,?,?,?,?,?,?,?,?,?)',
      b.crNumber, String(b.companyName).slice(0, 120), b.sector, b.legalForm || 'LLC', year, Number(b.employees) || 1, b.city || 'Muscat',
      b.riyadaCard ? 1 : 0, b.name, ownerScore);
    const u = db.run('INSERT INTO users (email, name, password_hash, role, company_id) VALUES (?,?,?,?,?)',
      email, String(b.name).slice(0, 80), auth.hashPassword(String(b.password)), 'SME', c.lastInsertRowid);
    return db.one('SELECT * FROM users WHERE id = ?', u.lastInsertRowid);
  });
  db.audit({ user, action: 'SME_REGISTERED', entity: 'company', entityId: user.company_id });
  return { token: auth.sign({ uid: user.id }), user: auth.publicUser(user) };
}));

router.get('/meta', (req, res) => res.json({ products: PRODUCTS, dataSources: DATA_SOURCES, sectors: SECTORS, modelVersion: MODEL_VERSION, aiEnabled: ai.isEnabled() }));

router.get('/banks', wrap(() => L.listBanks().map((b) => ({
  id: b.id, name: b.name, shortName: b.short_name, color: b.color, isIslamic: !!b.is_islamic, baseRate: b.base_rate,
  products: Object.entries(b.config.products).filter(([, p]) => p.enabled).map(([code, p]) => ({ code, name: BY_CODE[code].name, ...p })),
}))));

// ------------------------------------------------------------------ public: sales agent
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = `${req.ip}|${req.path}`;
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) return res.status(429).json({ error: 'Too many requests – please wait a few minutes.' });
    arr.push(now); hits.set(key, arr);
    if (hits.size > 5000) hits.clear();
    next();
  };
}
const asyncRoute = (fn) => async (req, res, next) => {
  try { res.json(await fn(req, res)); } catch (e) {
    if (e instanceof Anthropic.APIError) {
      console.error('AI error', e.status, e.message);
      return next(Object.assign(new Error(e.status === 429 ? 'The AI service is busy. Please try again in a minute.' : 'The AI service is unavailable right now. Please try again later.'), { status: 503 }));
    }
    next(e);
  }
};
function cleanHistory(raw) {
  const history = (Array.isArray(raw) ? raw : []).slice(-20)
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  while (history.length && history[0].role !== 'user') history.shift();
  if (!history.length || history[history.length - 1].role !== 'user') throw L.bad('Send a message');
  return history;
}
router.get('/sales/slots', rateLimit(60, 600000), wrap((req) => sales.freeSlots({ fromDate: req.query.from, limit: 12 })));
router.post('/sales/book', rateLimit(5, 600000), wrap((req) => {
  const b = req.body || {};
  return sales.bookMeeting({ name: b.name, company: b.company, role: b.role, segment: ['ANCHOR', 'SUPPLIER', 'DISTRIBUTOR', 'BANK', 'SME', 'OTHER'].includes(b.segment) ? b.segment : 'OTHER', email: b.email, phone: b.phone, slot: b.slot, topic: b.topic, channel: 'FORM' });
}));
router.post('/sales/chat', rateLimit(30, 600000), asyncRoute(async (req) => {
  const history = cleanHistory((req.body || {}).messages);
  const out = await sales.salesReply({ history, channel: 'CHAT' });
  return { reply: out.reply, toolsUsed: out.toolsUsed, generatedBy: out.generatedBy };
}));

// ------------------------------------------------------------------ authenticated
router.use(authenticate);

router.get('/me', wrap((req) => {
  const out = { user: req.user };
  if (req.user.company_id) out.company = L.getCompany(req.user.company_id);
  if (req.user.bank_id) { const b = L.getBank(req.user.bank_id); out.bank = { id: b.id, name: b.name, color: b.color, isIslamic: !!b.is_islamic }; }
  return out;
}));

// ---------- SME
const sme = requireRole('SME');
router.get('/sme/sources', sme, wrap((req) => L.listSources(req.user.company_id)));
router.get('/sme/sources/:type', sme, wrap((req) => L.getSourcePayload(req.user.company_id, req.params.type)));
router.post('/sme/sources/:type/connect', sme, wrap((req) => {
  if (!req.body || req.body.consent !== true) throw L.bad('Explicit customer consent is required to fetch data');
  return L.connectSource(req.user, req.user.company_id, req.params.type);
}));
router.get('/sme/eligibility', sme, wrap((req) => L.eligibility(req.user.company_id)));
router.get('/sme/invoices', sme, wrap((req) => L.listInvoices('supplier_company_id = ?', req.user.company_id)));
router.post('/sme/invoices', sme, wrap((req) => L.createInvoice(req.user, { ...req.body, supplierCompanyId: req.user.company_id, source: 'SME', confirmed: false })));
router.post('/sme/invoices/:id/fawtara', sme, asyncRoute((req) => C.verifyFawtara(req.user, Number(req.params.id))));
router.post('/sme/documents/extract', sme, rateLimit(20, 600000), asyncRoute(async (req) => {
  const b = req.body || {};
  const expected = ['INVOICE', 'LPO_OR_CONTRACT', 'CR_CERTIFICATE'].includes(b.expected) ? b.expected : null;
  const out = await docs.extractDocument({ mediaType: b.mediaType, dataBase64: b.dataBase64, expected });
  db.audit({ user: req.user, action: 'AI_DOCUMENT_READ', entity: 'company', entityId: req.user.company_id, details: { type: out.fields.documentType, confidence: out.fields.confidence } });
  return out;
}));
router.get('/sme/programs', sme, wrap((req) => L.listPrograms({ memberId: req.user.company_id })));
router.get('/sme/facilities', sme, wrap((req) => L.listFacilities({ companyId: req.user.company_id })));
router.post('/sme/quote', sme, wrap((req) => {
  const b = req.body || {};
  const bank = L.getBank(b.bankId);
  const company = L.getCompany(req.user.company_id);
  const r = L.runScoring({
    company, bank, productCode: b.productCode, amount: b.amount ? Number(b.amount) : null, tenorMonths: Number(b.tenorMonths) || undefined,
    structure: b.structure, contractValue: b.contractValue ? Number(b.contractValue) : null, programId: b.programId ? Number(b.programId) : null,
    invoiceIds: (b.invoiceIds || []).map(Number),
  });
  return { grade: r.grade, indicativeLimit: r.limit.recommended, basis: r.limit.basis, rate: r.pricing.rate, rateLabel: r.pricing.rateLabel, instalment: r.instalment, recommendation: r.recommendation };
}));

// ---------- applications (shared)
function canSee(user, app) {
  if (user.role === 'PLATFORM_ADMIN') return true;
  if (user.role === 'SME') return app.company_id === user.company_id;
  if (user.role === 'BANK_OFFICER' || user.role === 'BANK_ADMIN') return app.bank_id === user.bank_id && app.status !== 'DRAFT';
  return false;
}
function smeSafe(app) {
  // SMEs see their grade, offer and decision – not internal flags/PD/model internals
  if (!app.scoring) return { ...app, aiMemo: undefined };
  const { grade, score, limit, reasons } = app.scoring;
  return { ...app, scoring: { grade, score, limit: { recommended: limit.recommended }, reasons: { positive: reasons.positive, negative: reasons.negative.slice(0, 3) } }, recommendation: undefined, aiMemo: undefined };
}

router.get('/applications', wrap((req) => {
  const u = req.user;
  if (u.role === 'SME') return L.listApplications({ companyId: u.company_id });
  if (u.role === 'BANK_OFFICER' || u.role === 'BANK_ADMIN') return L.listApplications({ bankId: u.bank_id, status: req.query.status || undefined });
  if (u.role === 'PLATFORM_ADMIN') return L.listApplications({});
  throw L.forbidden();
}));
router.post('/applications', sme, wrap((req, res) => { res.status(201); return smeSafe(L.createApplication(req.user, req.body || {})); }));
router.get('/applications/:id', wrap((req) => {
  const app = L.getApplication(Number(req.params.id));
  if (!canSee(req.user, app)) throw L.notFound('Application');
  return req.user.role === 'SME' ? smeSafe(app) : app;
}));
router.get('/applications/:id/data', requireRole('BANK_OFFICER', 'BANK_ADMIN', 'PLATFORM_ADMIN'), wrap((req) => {
  const app = L.getApplication(Number(req.params.id));
  if (!canSee(req.user, app)) throw L.notFound('Application');
  return { company: L.getCompany(app.company_id), sources: L.listSources(app.company_id), data: L.loadData(app.company_id), history: L.behaviourHistory(app.company_id) };
}));
router.get('/applications/:id/audit', requireRole('BANK_OFFICER', 'BANK_ADMIN', 'PLATFORM_ADMIN'), wrap((req) => {
  const app = L.getApplication(Number(req.params.id));
  if (!canSee(req.user, app)) throw L.notFound('Application');
  return db.all("SELECT * FROM audit WHERE entity = 'application' AND entity_id = ? ORDER BY id", String(app.id)).map((a) => ({ ...a, details: db.parse(a.details) }));
}));
router.get('/applications/:id/offer-letter', wrap((req, res) => {
  const app = L.getApplication(Number(req.params.id));
  if (!canSee(req.user, app) || !app.offer) throw L.notFound('Offer');
  res.type('html').send(offerLetterHtml(app, L.getBank(app.bank_id), L.getCompany(app.company_id)));
}));
router.post('/applications/:id/submit', sme, wrap((req) => smeSafe(L.submitApplication(req.user, Number(req.params.id)))));
router.post('/applications/:id/accept', sme, wrap((req) => smeSafe(L.acceptOffer(req.user, Number(req.params.id)))));
router.post('/applications/:id/withdraw', sme, wrap((req) => smeSafe(L.withdraw(req.user, Number(req.params.id)))));
router.post('/applications/:id/decision', requireRole('BANK_OFFICER', 'BANK_ADMIN'), wrap((req) => L.decide(req.user, Number(req.params.id), req.body || {})));
router.post('/applications/:id/rescore', requireRole('BANK_OFFICER', 'BANK_ADMIN', 'PLATFORM_ADMIN'), wrap((req) => L.rescore(req.user, Number(req.params.id))));
router.post('/applications/:id/disburse', requireRole('BANK_OFFICER', 'BANK_ADMIN'), asyncRoute(async (req) => {
  const f = L.disburse(req.user, Number(req.params.id));
  try { return await C.bookInLms(req.user, f.id); } catch (e) { console.error('LMS booking failed', e.message); return { ...f, lmsError: 'Disbursed, but booking in the bank LMS failed – it will be retried at the next LMS sync.' }; }
}));

// ---------- AI agents
const aiWrap = (fn) => async (req, res, next) => {
  try { res.json(await fn(req, res)); } catch (e) {
    if (e instanceof Anthropic.APIError) {
      console.error('AI error', e.status, e.message);
      return next(Object.assign(new Error(e.status === 429 ? 'The AI service is busy. Please try again in a minute.' : 'The AI service is unavailable right now. Please try again later.'), { status: 503 }));
    }
    next(e);
  }
};
router.post('/applications/:id/ai-memo', requireRole('BANK_OFFICER', 'BANK_ADMIN'), aiWrap(async (req) => {
  const app = L.getApplication(Number(req.params.id));
  if (!canSee(req.user, app)) throw L.notFound('Application');
  if (!app.scoring) throw L.bad('Application has not been scored');
  const memo = await ai.draftCreditMemo({ app, data: L.loadData(app.company_id), company: L.getCompany(app.company_id) });
  const stored = { markdown: memo.markdown, generatedBy: memo.generatedBy, model: memo.model, at: new Date().toISOString(), by: req.user.name, scoreAtDraft: app.scoring.score };
  db.run("UPDATE applications SET ai_memo = ? WHERE id = ?", JSON.stringify(stored), app.id);
  db.audit({ user: req.user, action: 'AI_MEMO_DRAFTED', entity: 'application', entityId: app.id, details: { generatedBy: memo.generatedBy, model: memo.model, usage: memo.usage } });
  return stored;
}));
router.post('/sme/copilot', sme, aiWrap(async (req) => {
  const raw = Array.isArray((req.body || {}).messages) ? req.body.messages : [];
  const history = raw.slice(-20)
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  while (history.length && history[0].role !== 'user') history.shift();
  if (!history.length || history[history.length - 1].role !== 'user') throw L.bad('Send a question');
  const cid = req.user.company_id;
  const ctx = {
    company: () => L.getCompany(cid),
    offers: () => L.eligibility(cid),
    applications: () => L.listApplications({ companyId: cid }).map((a) => ({ ref: a.ref, product: a.productName, bank: a.bank_name, amount: a.amount, tenorMonths: a.tenor_months, grade: a.grade, status: a.status, updated: a.updated_at })),
    application: (ref) => {
      const row = db.one('SELECT id FROM applications WHERE ref = ? AND company_id = ?', String(ref || ''), cid);
      if (!row) return { error: `No application ${ref} for this company` };
      const a = smeSafe(L.getApplication(row.id));
      return { ref: a.ref, product: a.product.name, bank: a.bank_name, amount: a.amount, tenorMonths: a.tenor_months, status: a.status, offer: a.offer, decisionComment: a.decision ? a.decision.comment : null, grade: a.scoring && a.scoring.grade, reasons: a.scoring && a.scoring.reasons };
    },
    invoices: () => L.listInvoices('supplier_company_id = ?', cid).map((i) => ({ invoiceNo: i.invoice_no, buyer: i.buyer_name, amount: i.amount, due: i.due_date, status: i.status, confirmedByBuyer: !!i.confirmed_by_buyer })),
    sources: () => L.listSources(cid).map((s) => ({ source: s.label, status: s.status })),
  };
  const out = await ai.copilotReply({ history, ctx });
  db.audit({ user: req.user, action: 'AI_COPILOT_ANSWERED', entity: 'company', entityId: cid, details: { generatedBy: out.generatedBy, toolsUsed: out.toolsUsed } });
  return { reply: out.reply, toolsUsed: out.toolsUsed, generatedBy: out.generatedBy };
}));

// ---------- bank
const bankRole = requireRole('BANK_OFFICER', 'BANK_ADMIN');
router.get('/bank/dashboard', bankRole, wrap((req) => L.bankDashboard(req.user.bank_id)));
router.get('/bank/facilities', bankRole, wrap((req) => L.listFacilities({ bankId: req.user.bank_id })));
router.get('/facilities/:id', wrap((req) => {
  const f = L.getFacility(Number(req.params.id));
  const u = req.user;
  const ok = u.role === 'PLATFORM_ADMIN' || (u.bank_id && f.bank_id === u.bank_id) || (u.role === 'SME' && f.company_id === u.company_id);
  if (!ok) throw L.notFound('Facility');
  return f;
}));
router.post('/facilities/:id/repayments', bankRole, wrap((req) => L.recordRepayment(req.user, Number(req.params.id), req.body || {})));
router.get('/bank/config', bankRole, wrap((req) => {
  const b = L.getBank(req.user.bank_id);
  return { id: b.id, name: b.name, baseRate: b.base_rate, isIslamic: !!b.is_islamic, config: b.config };
}));
router.put('/bank/config', requireRole('BANK_ADMIN'), wrap((req) => {
  const b = L.getBank(req.user.bank_id);
  const body = req.body || {};
  const next = deepMerge(b.config, body.config || {});
  const w = next.scorecard.weights;
  const tot = Object.values(w).reduce((s, x) => s + Number(x), 0);
  if (!(tot > 0)) throw L.bad('Scorecard weights must be positive');
  for (const k of Object.keys(w)) w[k] = Math.round((Number(w[k]) / tot) * 1000) / 1000;
  const c = next.scorecard.gradeCutoffs;
  if (!(c.A > c.B && c.B > c.C && c.C > c.D)) throw L.bad('Grade cut-offs must be strictly descending A > B > C > D');
  for (const [code, p] of Object.entries(next.products)) {
    if (!BY_CODE[code]) throw L.bad(`Unknown product ${code}`);
    if (p.minAmount > p.maxAmount || p.minTenor > p.maxTenor) throw L.bad(`${BY_CODE[code].name}: min must not exceed max`);
  }
  const baseRate = body.baseRate !== undefined ? Number(body.baseRate) : b.base_rate;
  if (!(baseRate >= 0 && baseRate < 25)) throw L.bad('Invalid base rate');
  db.run('UPDATE banks SET config = ?, base_rate = ? WHERE id = ?', JSON.stringify(next), baseRate, b.id);
  db.audit({ user: req.user, action: 'BANK_CONFIG_UPDATED', entity: 'bank', entityId: b.id, details: body });
  return { id: b.id, name: b.name, baseRate, config: next };
}));
router.get('/programs', wrap((req) => {
  const u = req.user;
  if (u.bank_id) return L.listPrograms({ bankId: u.bank_id });
  if (u.role === 'ANCHOR') return L.listPrograms({ anchorId: u.company_id });
  if (u.role === 'SME') return L.listPrograms({ memberId: u.company_id });
  return L.listPrograms();
}));
router.get('/anchors', bankRole, wrap(() => db.all('SELECT id, name, cr_number, sector, anchor_rating FROM companies WHERE is_anchor = 1 ORDER BY name')));
router.post('/programs', requireRole('BANK_ADMIN'), wrap((req, res) => {
  const b = req.body || {};
  const anchor = db.one('SELECT * FROM companies WHERE id = ? AND is_anchor = 1', Number(b.anchorCompanyId));
  if (!anchor) throw L.bad('Anchor not found');
  if (!['REVERSE_FACTORING', 'DEALER_FIN'].includes(b.type)) throw L.bad('Invalid programme type');
  const limit = Number(b.programLimit), spread = Number(b.spread), adv = Number(b.advanceRate), days = Number(b.maxTenorDays);
  if (!(limit > 0) || !(spread >= 0) || !(adv > 0 && adv <= 1) || !(days > 0)) throw L.bad('Invalid programme parameters');
  const r = db.run('INSERT INTO programs (bank_id, anchor_company_id, type, name, program_limit, spread, advance_rate, max_tenor_days) VALUES (?,?,?,?,?,?,?,?)',
    req.user.bank_id, anchor.id, b.type, String(b.name || `${anchor.name} ${BY_CODE[b.type].name}`).slice(0, 120), limit, spread, adv, days);
  db.audit({ user: req.user, action: 'PROGRAM_CREATED', entity: 'program', entityId: r.lastInsertRowid, details: b });
  res.status(201);
  return L.getProgram(r.lastInsertRowid);
}));

// ---------- anchor
const anchor = requireRole('ANCHOR');
function addMember(user, programId, crNumber) {
  const p = L.getProgram(programId);
  const ok = user.role === 'ANCHOR' ? p.anchor_company_id === user.company_id : user.bank_id === p.bank_id;
  if (!ok) throw L.forbidden();
  const c = db.one('SELECT * FROM companies WHERE cr_number = ?', String(crNumber || ''));
  if (!c) throw L.bad('No registered SME with that CR number – invite them to register on the platform first');
  if (c.id === p.anchor_company_id) throw L.bad('Anchor cannot be its own programme member');
  if (!p.members.includes(c.id)) {
    db.run('UPDATE programs SET members = ? WHERE id = ?', JSON.stringify([...p.members, c.id]), p.id);
    db.audit({ user, action: 'PROGRAM_MEMBER_ADDED', entity: 'program', entityId: p.id, details: { company: c.name } });
  }
  return L.getProgram(p.id);
}
router.post('/programs/:id/members', requireRole('ANCHOR', 'BANK_ADMIN'), wrap((req) => addMember(req.user, Number(req.params.id), (req.body || {}).crNumber)));

router.get('/anchor/overview', anchor, wrap((req) => {
  const programs = L.listPrograms({ anchorId: req.user.company_id });
  const invoices = L.listInvoices('buyer_company_id = ?', req.user.company_id)
    .map((i) => ({ ...i, supplierName: db.one('SELECT name FROM companies WHERE id = ?', i.supplier_company_id).name }));
  return { company: L.getCompany(req.user.company_id), programs, invoices };
}));
router.post('/anchor/payables', anchor, wrap((req, res) => {
  const b = req.body || {};
  const me = L.getCompany(req.user.company_id);
  const supplier = db.one('SELECT * FROM companies WHERE cr_number = ?', String(b.supplierCr || ''));
  if (!supplier) throw L.bad('Supplier not found');
  const member = L.listPrograms({ anchorId: me.id }).some((p) => p.members.includes(supplier.id));
  if (!member) throw L.bad('Supplier is not onboarded to any of your programmes');
  res.status(201);
  return L.createInvoice(req.user, {
    supplierCompanyId: supplier.id, buyerName: me.name, buyerCr: me.cr_number, buyerRating: 'A',
    invoiceNo: b.invoiceNo, amount: b.amount, issueDate: b.issueDate, dueDate: b.dueDate, source: 'ANCHOR', confirmed: true,
  });
}));
router.post('/anchor/invoices/:id/confirm', anchor, wrap((req) => {
  const inv = L.getInvoice(Number(req.params.id));
  if (inv.buyer_company_id !== req.user.company_id) throw L.notFound('Invoice');
  if (inv.status !== 'OPEN') throw L.bad(`Invoice is ${inv.status}`);
  db.run("UPDATE invoices SET confirmed_by_buyer = 1, status = 'CONFIRMED' WHERE id = ?", inv.id);
  db.audit({ user: req.user, action: 'INVOICE_CONFIRMED', entity: 'invoice', entityId: inv.id });
  return L.getInvoice(inv.id);
}));

// ---------- bank LMS integration
router.get('/bank/lms', bankRole, wrap((req) => {
  const bank = L.getBank(req.user.bank_id);
  const cfg = (bank.config.integrations && bank.config.integrations.lms) || {};
  const conn = C.getConnector('bank', bank.id, 'LMS');
  return { mode: cfg.mode === 'live' ? 'live' : 'sandbox', baseUrl: cfg.baseUrl || null, lastSyncAt: conn && conn.last_sync_at, lastResult: conn && conn.last_result };
}));
router.post('/bank/lms/sync', bankRole, asyncRoute((req) => C.syncLms(req.user, req.user.bank_id)));

// ---------- anchor ERP integration
router.get('/anchor/erp', requireRole('ANCHOR'), wrap((req) => ['SAP', 'CSV'].map((kind) => {
  const c = C.getConnector('company', req.user.company_id, kind);
  return { kind, configured: !!c, live: kind === 'SAP' && !!(c && c.config.baseUrl && c.config.username && process.env[`SAP_PASSWORD_${c.id}`]), baseUrl: c && c.config.baseUrl ? c.config.baseUrl : null, supplierMap: c ? c.config.supplierMap || {} : {}, lastSyncAt: c && c.last_sync_at, lastResult: c && c.last_result };
})));
router.post('/anchor/erp/preview', requireRole('ANCHOR'), asyncRoute((req) => C.erpPreview(req.user, req.body || {})));
router.post('/anchor/erp/import', requireRole('ANCHOR'), asyncRoute((req) => C.erpImport(req.user, req.body || {})));
router.put('/anchor/erp/supplier-map', requireRole('ANCHOR'), wrap((req) => {
  const c = C.setSupplierMap(req.user, (req.body || {}).source, (req.body || {}).supplierMap);
  return { kind: c.kind, supplierMap: c.config.supplierMap };
}));

// ---------- platform admin
router.get('/admin/leads', requireRole('PLATFORM_ADMIN'), wrap(() => db.all(`SELECT l.*, m.starts_at, m.topic, m.status AS meeting_status FROM leads l LEFT JOIN meetings m ON m.lead_id = l.id ORDER BY l.id DESC LIMIT 300`)));
const admin = requireRole('PLATFORM_ADMIN');
router.get('/admin/overview', admin, wrap(() => ({
  banks: L.listBanks().map((b) => ({ id: b.id, name: b.name, color: b.color, isIslamic: !!b.is_islamic, baseRate: b.base_rate, ...L.bankDashboard(b.id).totals })),
  companies: db.one('SELECT COUNT(*) AS n FROM companies WHERE is_anchor = 0').n,
  anchors: db.one('SELECT COUNT(*) AS n FROM companies WHERE is_anchor = 1').n,
  applications: db.one("SELECT COUNT(*) AS n FROM applications WHERE status != 'DRAFT'").n,
  registry: db.all(`SELECT r.*, i.invoice_no, i.amount, i.buyer_name, c.name AS supplier_name FROM registry r
     JOIN invoices i ON i.id = r.invoice_id JOIN companies c ON c.id = i.supplier_company_id ORDER BY r.registered_at DESC LIMIT 100`),
})));
router.get('/admin/audit', admin, wrap((req) => db.all('SELECT * FROM audit ORDER BY id DESC LIMIT ?', Math.min(500, Number(req.query.limit) || 200))
  .map((a) => ({ ...a, details: db.parse(a.details) }))));
router.get('/admin/companies', admin, wrap(() => db.all('SELECT * FROM companies ORDER BY is_anchor DESC, name')));

module.exports = router;
