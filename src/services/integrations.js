'use strict';
/**
 * Mock external connectors. In production each function is replaced by a real
 * adapter (open-banking AISP, tax-authority API, credit bureau, e-invoicing/ERP,
 * card acquirer) behind the same interface. Data is deterministic per CR number
 * so demos and tests are reproducible.
 */
const crypto = require('crypto');

function rng(seed) {
  let a = crypto.createHash('sha256').update(String(seed)).digest().readUInt32LE(0);
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (r, lo, hi) => lo + r() * (hi - lo);
const round = (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d;

const PROFILES = {
  strong:  { inflow: [60000, 90000], cv: 0.10, margin: 0.10, bounced: 0, growth: 0.12, bureau: [730, 800], dpd: 0,  enq: 1, exposure: 0.15, onTime: 1.0,  vatRatio: 0.95, conc: 0.28, mix: ['GOV', 'A', 'A', 'B'], dso: 50,  dil: 0.01, buffer: 0.30 },
  average: { inflow: [25000, 40000], cv: 0.22, margin: 0.07, bounced: 1, growth: 0.04, bureau: [640, 700], dpd: 0,  enq: 3, exposure: 0.30, onTime: 0.75, vatRatio: 1.05, conc: 0.50, mix: ['A', 'B', 'B', 'C'], dso: 75,  dil: 0.03, buffer: 0.18 },
  weak:    { inflow: [15000, 25000], cv: 0.45, margin: -0.02, bounced: 4, growth: -0.15, bureau: [520, 580], dpd: 45, enq: 7, exposure: 0.60, onTime: 0.5,  vatRatio: 1.45, conc: 0.82, mix: ['C', 'C', 'D'], dso: 120, dil: 0.08, buffer: 0.05 },
  startup: { inflow: [9000, 14000],  cv: 0.20, margin: 0.07, bounced: 0, growth: 0.20, bureau: [650, 710], dpd: 0,  enq: 2, exposure: 0.10, onTime: 1.0,  vatRatio: 1.00, conc: 0.15, mix: ['RETAIL'], dso: 3, dil: 0.0, buffer: 0.20 },
};

const BUYER_NAMES = {
  GOV: ['Ministry of Transport', 'Ministry of Health', 'Muscat Municipality', 'Ministry of Education'],
  A: ['Majan Petrochemicals SAOG', 'Oman Gulf Logistics SAOG', 'Batinah Cement Company'],
  B: ['Seeb Contracting LLC', 'Ruwi Trading House', 'Sur Marine Services'],
  C: ['Ibri General Trading', 'Barka Builders', 'Quriyat Supplies'],
  D: ['Small Ventures Est.', 'Al Mudhaibi Traders'],
  RETAIL: ['Walk-in retail customers'],
};

function profileOf(company) {
  if (company.profile && PROFILES[company.profile]) return company.profile;
  const keys = ['strong', 'average', 'average', 'weak'];
  return keys[Math.floor(rng(company.cr_number + 'profile')() * keys.length)];
}

function lastMonths(n, now = new Date()) {
  const out = [];
  for (let i = n; i >= 1; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
}

function bankStatements(company, now = new Date()) {
  const p = PROFILES[profileOf(company)];
  const r = rng(company.cr_number + 'bs');
  const base = between(r, ...p.inflow);
  const months = lastMonths(12, now).map((month, i) => {
    const trend = 1 + p.growth * ((i - 5.5) / 6);
    const inflow = base * trend * (1 + (r() * 2 - 1) * p.cv * 1.1);
    const outflow = inflow * (1 - p.margin) * (1 + (r() * 2 - 1) * 0.04);
    const avgBalance = inflow * (p.buffer + 0.2);
    const minBalance = Math.max(0, inflow * p.buffer * between(r, 0.6, 1.2));
    return { month, inflow: round(inflow), outflow: round(outflow), avgBalance: round(avgBalance), minBalance: round(minBalance), bounced: 0 };
  });
  for (let k = 0; k < p.bounced; k++) months[Math.floor(r() * 12)].bounced += 1;
  return {
    provider: 'Open Banking aggregator (sandbox)',
    accountMasked: `OM** **** **** ${String(Math.floor(r() * 9000) + 1000)}`,
    currency: 'OMR',
    months,
  };
}

function vatReturns(company, now = new Date()) {
  const p = PROFILES[profileOf(company)];
  const bs = bankStatements(company, now);
  const r = rng(company.cr_number + 'vat');
  const yearInflow = bs.months.reduce((s, m) => s + m.inflow, 0);
  const returns = [];
  for (let q = 7; q >= 0; q--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3 * q - 3, 1));
    const period = `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
    const yearAdj = q >= 4 ? 1 / (1 + p.growth) : 1;
    const turnover = (yearInflow / 4) * p.vatRatio * yearAdj * (1 + (r() * 2 - 1) * 0.06);
    const onTime = r() < p.onTime;
    returns.push({
      period,
      turnover: round(turnover),
      outputVat: round(turnover * 0.05),
      inputVat: round(turnover * 0.05 * between(r, 0.5, 0.7)),
      filedOnTime: onTime,
      daysLate: onTime ? 0 : Math.ceil(between(r, 5, 40)),
    });
  }
  return {
    provider: 'Tax Authority e-services (sandbox)',
    vatin: `OM11000${String(Math.floor(r() * 90000) + 10000)}`,
    returns,
  };
}

function bureauReport(company, now = new Date()) {
  const p = PROFILES[profileOf(company)];
  const r = rng(company.cr_number + 'bureau');
  const bs = bankStatements(company, now);
  const turnover = bs.months.reduce((s, m) => s + m.inflow, 0);
  const exposure = turnover * p.exposure * between(r, 0.85, 1.15);
  return {
    provider: 'Credit bureau – Mala\'a (sandbox)',
    reportId: 'MCR-' + crypto.createHash('md5').update(company.cr_number).digest('hex').slice(0, 10).toUpperCase(),
    score: Math.round(between(r, ...p.bureau)),
    existingExposure: round(exposure),
    monthlyObligations: round(exposure / 36),
    activeFacilities: Math.max(0, Math.round(p.exposure * 10 + r() * 2 - 1)),
    maxDpd12m: p.dpd,
    enquiries6m: p.enq,
    defaults: 0,
  };
}

function tradeData(company, now = new Date()) {
  const p = PROFILES[profileOf(company)];
  const r = rng(company.cr_number + 'trade');
  const n = p.mix.length;
  const rest = n > 1 ? (1 - p.conc) / (n - 1) : 0;
  const buyers = p.mix.map((rating, i) => {
    const names = BUYER_NAMES[rating];
    return {
      name: names[Math.floor(r() * names.length)] + (i && rating === p.mix[i - 1] ? ` (${i})` : ''),
      rating,
      share: round(i === 0 ? p.conc : rest, 3),
      avgDaysToPay: Math.round(p.dso * between(r, 0.8, 1.2)),
    };
  });
  const bs = bankStatements(company, now);
  const avgIn = bs.months.reduce((s, m) => s + m.inflow, 0) / 12;
  return {
    provider: 'E-invoicing / ERP connector (sandbox)',
    buyers,
    dilutionRate: p.dil,
    anchorPurchasesMonthly: round(avgIn * 0.45),
  };
}

function posData(company, now = new Date()) {
  const bs = bankStatements(company, now);
  const share = ['Retail', 'Food & Beverage', 'Hospitality'].includes(company.sector) ? 0.65 : 0.1;
  const months = bs.months.map((m) => ({ month: m.month, cardSales: round(m.inflow * share) }));
  return {
    provider: 'Card acquirer (sandbox)',
    merchantId: 'MID' + company.cr_number,
    months,
    avgMonthlyCardSales: round(months.reduce((s, m) => s + m.cardSales, 0) / months.length),
  };
}

const FETCHERS = { BANK_STATEMENTS: bankStatements, VAT: vatReturns, BUREAU: bureauReport, TRADE: tradeData, POS: posData };

function fetchSource(type, company, now) {
  const f = FETCHERS[type];
  if (!f) throw Object.assign(new Error(`Unknown data source ${type}`), { status: 400 });
  return f(company, now);
}

/** Mock commercial-registry lookup. */
function lookupCr(crNumber) {
  if (!/^\d{7}$/.test(String(crNumber))) return { valid: false, reason: 'CR number must be 7 digits' };
  return { valid: true, status: 'ACTIVE', registry: 'Commercial Registry (sandbox)' };
}

module.exports = { fetchSource, lookupCr, profileOf, PROFILES };
