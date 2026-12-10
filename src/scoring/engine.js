'use strict';
/**
 * Raseed SME Risk Scorecard (RSC-1.0)
 *
 * Expert scorecard combining six blocks of alternative + traditional data into a
 * 0–100 score, a risk grade (A–E), a calibrated PD, a product-specific limit,
 * risk-based pricing, explainable reason codes and bank policy flags.
 *
 * The engine RECOMMENDS. The partner bank's credit officer DECIDES.
 * Pure function: no I/O, fully deterministic, unit tested.
 */
const { BY_CODE } = require('./products');

const MODEL_VERSION = 'RSC-1.0 expert scorecard';
const GRADES = ['A', 'B', 'C', 'D', 'E'];

const SECTOR_RISK = {
  'Healthcare': 'LOW', 'IT Services': 'LOW', 'Education': 'LOW', 'Professional Services': 'LOW',
  'Trading': 'MEDIUM', 'Manufacturing': 'MEDIUM', 'Logistics': 'MEDIUM', 'Oil & Gas Services': 'MEDIUM',
  'Retail': 'MEDIUM', 'Food & Beverage': 'MEDIUM',
  'Construction': 'HIGH', 'Hospitality': 'HIGH', 'Fisheries': 'HIGH', 'Agriculture': 'HIGH', 'Real Estate': 'HIGH',
};
const SECTORS = Object.keys(SECTOR_RISK);
const BUYER_RATING_SCORE = { GOV: 100, A: 90, B: 70, C: 45, D: 20, RETAIL: 60 };
const ADVANCE_RATE = { GOV: 0.9, A: 0.85, B: 0.8, C: 0.7, D: 0.5, RETAIL: 0.6 };
const ANCHOR_SCORE = { AAA: 98, AA: 94, A: 90, BBB: 80, BB: 68, B: 55 };
const GRADE_FACTOR = { A: 1, B: 0.85, C: 0.7, D: 0.5, E: 0 };

// ---------- math helpers ----------
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const lin = (x, x0, y0, x1, y1) => {
  if (!Number.isFinite(x)) return Math.min(y0, y1);
  const t = clamp((x - x0) / (x1 - x0), 0, 1);
  return y0 + t * (y1 - y0);
};
const sum = (a) => a.reduce((s, x) => s + x, 0);
const mean = (a) => (a.length ? sum(a) / a.length : 0);
const stdev = (a) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(sum(a.map((x) => (x - m) ** 2)) / (a.length - 1));
};
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const pct = (x, d = 0) => `${round(x * 100, d)}%`;
const omr = (x) => `OMR ${Math.round(x).toLocaleString('en-US')}`;

/** Monthly annuity payment. */
function annuity(principal, annualRatePct, months) {
  const r = annualRatePct / 100 / 12;
  if (r === 0) return principal / months;
  return (principal * r) / (1 - (1 + r) ** -months);
}
/** Present value of a level monthly payment stream. */
function pvAnnuity(payment, annualRatePct, months) {
  const r = annualRatePct / 100 / 12;
  if (r === 0) return payment * months;
  return (payment * (1 - (1 + r) ** -months)) / r;
}

/** Calibrated logistic PD curve: score 90 → ~0.5%, 70 → ~2.6%, 50 → ~12%. */
function scoreToPd(score) {
  return 1 / (1 + Math.exp(-(2.135 - 0.0825 * score)));
}

function gradeFor(score, cutoffs) {
  if (score >= cutoffs.A) return 'A';
  if (score >= cutoffs.B) return 'B';
  if (score >= cutoffs.C) return 'C';
  if (score >= cutoffs.D) return 'D';
  return 'E';
}

function factor(code, label, display, score, weight, good, bad) {
  const s = round(clamp(score, 0, 100), 1);
  return {
    code, label, display, score: s, weight,
    impact: s >= 75 ? 'POSITIVE' : s <= 45 ? 'NEGATIVE' : 'NEUTRAL',
    message: s >= 60 ? good : bad,
  };
}

function block(key, label, factors, available = true) {
  const w = sum(factors.map((f) => f.weight));
  const score = available && w > 0 ? sum(factors.map((f) => f.score * f.weight)) / w : 40;
  return { key, label, available, score: round(score, 1), factors };
}

// ---------- derived metrics ----------
function deriveMetrics(input) {
  const { company, data = {}, now = new Date() } = input;
  const bs = data.BANK_STATEMENTS;
  const vat = data.VAT;
  const bureau = data.BUREAU;
  const m = {};

  m.businessAgeYears = round(now.getFullYear() - company.established_year + (now.getMonth() / 12), 1);

  if (bs && bs.months && bs.months.length) {
    const months = bs.months;
    const inflows = months.map((x) => x.inflow);
    const outflows = months.map((x) => x.outflow);
    m.bankInflows12m = sum(inflows);
    m.avgMonthlyInflow = mean(inflows);
    m.avgMonthlyOutflow = mean(outflows);
    m.inflowCv = m.avgMonthlyInflow ? stdev(inflows) / m.avgMonthlyInflow : 1;
    m.netCashMargin = m.bankInflows12m ? (m.bankInflows12m - sum(outflows)) / m.bankInflows12m : 0;
    m.bouncedCheques12m = sum(months.map((x) => x.bounced || 0));
    const avgMin = mean(months.map((x) => x.minBalance));
    m.bufferDays = m.avgMonthlyOutflow ? (avgMin / m.avgMonthlyOutflow) * 30 : 0;
    const half = Math.floor(inflows.length / 2);
    const prev = sum(inflows.slice(0, half));
    const last = sum(inflows.slice(half));
    m.inflowGrowth = prev ? last / prev - 1 : 0;
  }

  if (vat && vat.returns && vat.returns.length) {
    const rets = vat.returns;
    const last4 = rets.slice(-4);
    const prev4 = rets.slice(-8, -4);
    m.vatTurnover12m = sum(last4.map((r) => r.turnover));
    m.vatOnTimeRatio = rets.filter((r) => r.filedOnTime).length / rets.length;
    m.vatLateFilings = rets.filter((r) => !r.filedOnTime).length;
    m.vatGrowth = prev4.length === 4 ? m.vatTurnover12m / sum(prev4.map((r) => r.turnover)) - 1 : null;
    m.vatToBankRatio = m.bankInflows12m ? m.vatTurnover12m / m.bankInflows12m : null;
  }

  m.annualTurnover = m.vatTurnover12m || (m.bankInflows12m ? m.bankInflows12m * 0.9 : 0);

  if (bureau) {
    m.bureauScore = bureau.score;
    m.existingExposure = bureau.existingExposure || 0;
    m.monthlyObligations = bureau.monthlyObligations || 0;
    m.leverage = m.annualTurnover ? m.existingExposure / m.annualTurnover : 1;
  }

  if (bs && m.avgMonthlyInflow !== undefined) {
    // Cash flow available for debt service: net operating cash + existing debt service already in outflows
    m.cfads = Math.max(0, m.avgMonthlyInflow - m.avgMonthlyOutflow + (m.monthlyObligations || 0));
    m.dscrExisting = m.monthlyObligations ? m.cfads / m.monthlyObligations : null;
  }
  return m;
}

// ---------- blocks ----------
function cashflowBlock(m, data) {
  if (!data.BANK_STATEMENTS) return block('cashflow', 'Cash flow behaviour', [], false);
  return block('cashflow', 'Cash flow behaviour', [
    factor('CF_VOLATILITY', 'Inflow stability', `CV ${pct(m.inflowCv)}`, lin(m.inflowCv, 0.15, 100, 0.7, 0), 0.25,
      'Stable monthly inflows', 'Volatile monthly inflows'),
    factor('CF_NET_MARGIN', 'Net cash margin', pct(m.netCashMargin, 1), lin(m.netCashMargin, -0.05, 0, 0.12, 100), 0.25,
      'Healthy net cash generation', 'Weak or negative net cash generation'),
    factor('CF_BOUNCED', 'Returned cheques (12m)', String(m.bouncedCheques12m), [100, 70, 40, 10][m.bouncedCheques12m] ?? 0, 0.2,
      'No / few returned cheques', 'Multiple returned cheques in last 12 months'),
    factor('CF_BUFFER', 'Liquidity buffer', `${round(m.bufferDays, 0)} days`, lin(m.bufferDays, 2, 0, 20, 100), 0.15,
      'Adequate minimum balances', 'Thin liquidity buffer (low minimum balances)'),
    factor('CF_TREND', 'Inflow trend (H2 vs H1)', pct(m.inflowGrowth, 1), lin(m.inflowGrowth, -0.25, 0, 0.15, 100), 0.15,
      'Growing inflows', 'Declining inflows'),
  ]);
}

function taxBlock(m, data) {
  if (!data.VAT) return block('tax', 'Tax & turnover (VAT)', [], false);
  const ratio = m.vatToBankRatio;
  let consistency = 60;
  if (ratio !== null) {
    consistency = ratio < 0.75 ? lin(ratio, 0.4, 0, 0.75, 100) : ratio > 1.15 ? lin(ratio, 1.15, 100, 1.6, 0) : 100;
  }
  return block('tax', 'Tax & turnover (VAT)', [
    factor('TAX_TIMELINESS', 'VAT filing discipline', `${pct(m.vatOnTimeRatio)} on time`, lin(m.vatOnTimeRatio, 0.5, 0, 1, 100), 0.4,
      'VAT returns filed on time', 'Late VAT filings'),
    factor('TAX_GROWTH', 'Declared turnover growth (YoY)', m.vatGrowth === null ? 'n/a' : pct(m.vatGrowth, 1),
      m.vatGrowth === null ? 60 : lin(m.vatGrowth, -0.2, 0, 0.15, 100), 0.3,
      'Growing declared turnover', 'Declining declared turnover'),
    factor('TAX_CONSISTENCY', 'VAT turnover vs bank inflows', ratio === null ? 'n/a' : `${round(ratio, 2)}x`, consistency, 0.3,
      'Declared turnover consistent with bank inflows', 'Declared turnover inconsistent with bank inflows'),
  ]);
}

function bureauBlock(m, data) {
  const b = data.BUREAU;
  if (!b) return block('bureau', 'Credit bureau', [], false);
  const dpdScore = b.maxDpd12m === 0 ? 100 : b.maxDpd12m <= 30 ? 60 : b.maxDpd12m <= 60 ? 25 : 0;
  return block('bureau', 'Credit bureau', [
    factor('BUR_SCORE', 'Bureau score', String(b.score), lin(b.score, 450, 0, 800, 100), 0.35,
      'Strong bureau score', 'Weak bureau score'),
    factor('BUR_DPD', 'Max days past due (12m)', `${b.maxDpd12m} days`, dpdScore, 0.35,
      'Clean repayment history', 'Past-due history on existing facilities'),
    factor('BUR_ENQUIRIES', 'Credit enquiries (6m)', String(b.enquiries6m), lin(b.enquiries6m, 1, 100, 8, 0), 0.1,
      'Limited recent credit seeking', 'High number of recent credit enquiries'),
    factor('BUR_LEVERAGE', 'Existing debt / turnover', pct(m.leverage), lin(m.leverage, 0.2, 100, 0.8, 0), 0.2,
      'Low existing leverage', 'High existing leverage'),
  ]);
}

function tradeBlock(m, data) {
  const t = data.TRADE;
  if (!t || !t.buyers || !t.buyers.length) return block('trade', 'Trade & buyer quality', [], false);
  const top = Math.max(...t.buyers.map((b) => b.share));
  const quality = sum(t.buyers.map((b) => (BUYER_RATING_SCORE[b.rating] ?? 50) * b.share)) / sum(t.buyers.map((b) => b.share));
  const dso = sum(t.buyers.map((b) => b.avgDaysToPay * b.share)) / sum(t.buyers.map((b) => b.share));
  m.topBuyerConcentration = top;
  m.weightedDso = dso;
  return block('trade', 'Trade & buyer quality', [
    factor('TR_CONCENTRATION', 'Top buyer concentration', pct(top), lin(top, 0.3, 100, 0.85, 10), 0.3,
      'Diversified buyer base', 'High dependence on a single buyer'),
    factor('TR_BUYER_QUALITY', 'Buyer credit quality', `${round(quality, 0)}/100`, quality, 0.35,
      'Strong-quality buyers (government / rated corporates)', 'Weak buyer credit quality'),
    factor('TR_DSO', 'Buyer days-to-pay', `${round(dso, 0)} days`, lin(dso, 45, 100, 150, 0), 0.2,
      'Buyers pay promptly', 'Slow-paying buyers'),
    factor('TR_DILUTION', 'Dilution (credit notes / disputes)', pct(t.dilutionRate, 1), lin(t.dilutionRate, 0.02, 100, 0.12, 0), 0.15,
      'Low invoice dilution', 'High invoice dilution / disputes'),
  ]);
}

function profileBlock(m, company) {
  const risk = SECTOR_RISK[company.sector] || 'MEDIUM';
  const owner = company.owner_bureau_score;
  return block('profile', 'Business & owner profile', [
    factor('PR_AGE', 'Years in business', `${m.businessAgeYears} yrs`, lin(m.businessAgeYears, 1, 10, 7, 100), 0.35,
      'Established business', 'Young business with limited track record'),
    factor('PR_SECTOR', 'Sector risk', risk, { LOW: 100, MEDIUM: 65, HIGH: 35 }[risk], 0.25,
      'Lower-risk sector', 'Higher-risk sector'),
    factor('PR_OWNER', 'Owner / guarantor bureau', owner ? String(owner) : 'n/a', owner ? lin(owner, 450, 0, 800, 100) : 50, 0.3,
      'Strong owner credit profile', 'Weak owner credit profile'),
    factor('PR_RIYADA', 'SME authority (Riyada) card', company.riyada_card ? 'Yes' : 'No', company.riyada_card ? 100 : 50, 0.1,
      'Registered with SME authority', 'Not registered with SME authority'),
  ]);
}

function behaviourBlock(history) {
  if (!history || !history.facilities) {
    return block('behaviour', 'Platform repayment behaviour', [
      factor('BH_NEW', 'Platform history', 'New to platform', 55, 1, 'New customer – neutral', 'New customer – no repayment history'),
    ]);
  }
  const lateRatio = history.latePayments / Math.max(1, history.instalmentsPaid + history.latePayments);
  return block('behaviour', 'Platform repayment behaviour', [
    factor('BH_REPAYMENT', 'On-time repayments', `${history.instalmentsPaid} paid / ${history.latePayments} late`,
      lin(lateRatio, 0, 100, 0.3, 0), 1, 'Good repayment record on the platform', 'Late repayments on the platform'),
  ]);
}

// ---------- limits ----------
function computeLimit(ctx) {
  const { product, m, grade, rate, bankProduct, policy, program, invoices = [], application, data } = ctx;
  const gf = GRADE_FACTOR[grade];
  const turnover = m.annualTurnover || 0;
  let limit = 0;
  let basis = '';
  switch (product.code) {
    case 'INVOICE_FIN': {
      const cap = turnover * 0.25 * gf;
      // A Fawtara-cleared e-invoice is verified evidence: +5 points of advance, capped at 95%.
      const adv = (i) => Math.min(0.95, (ADVANCE_RATE[i.buyer_rating] ?? 0.7) + (i.fawtara_status === 'CLEARED' ? 0.05 : 0));
      const eligible = sum(invoices.map((i) => i.amount * adv(i)));
      const cleared = invoices.filter((i) => i.fawtara_status === 'CLEARED').length;
      limit = invoices.length ? Math.min(eligible, cap) : cap;
      basis = invoices.length
        ? `Advance on ${invoices.length} invoice(s) (${omr(eligible)}${cleared ? `, ${cleared} Fawtara-verified` : ''}), capped at 25% of turnover × grade factor ${gf}`
        : `25% of annual turnover (${omr(turnover)}) × grade factor ${gf}`;
      break;
    }
    case 'VAT_WC': {
      const p = { A: 0.25, B: 0.2, C: 0.15, D: 0.1, E: 0 }[grade];
      limit = (m.vatTurnover12m || 0) * p;
      basis = `${pct(p)} of VAT-declared 12m turnover (${omr(m.vatTurnover12m || 0)})`;
      break;
    }
    case 'REVERSE_FACTORING': {
      const conf = invoices.filter((i) => i.confirmed_by_buyer);
      const adv = program ? program.advance_rate : 0.9;
      const remaining = program ? program.remaining ?? program.program_limit : 0;
      const eligible = sum(conf.map((i) => i.amount)) * adv;
      limit = Math.min(eligible, remaining);
      basis = `${pct(adv)} of ${conf.length} anchor-confirmed invoice(s), within programme headroom ${omr(remaining)}`;
      break;
    }
    case 'DEALER_FIN': {
      const monthly = (data.TRADE && data.TRADE.anchorPurchasesMonthly) || 0;
      const remaining = program ? program.remaining ?? program.program_limit : 0;
      limit = Math.min(monthly * 2 * gf, remaining);
      basis = `2 months of anchor purchases (${omr(monthly)}/month) × grade factor ${gf}, within programme headroom`;
      break;
    }
    case 'TERM_LOAN': {
      const tenor = application.tenorMonths || bankProduct.maxTenor;
      const maxInstalment = Math.max(0, (m.cfads || 0) / policy.minDSCR - (m.monthlyObligations || 0));
      const dscrLimit = pvAnnuity(maxInstalment, rate, tenor);
      const cap = turnover * 0.5 * gf;
      limit = Math.min(dscrLimit, cap);
      basis = `DSCR ≥ ${policy.minDSCR}x: max instalment ${omr(maxInstalment)}/month over ${tenor} months, capped at 50% of turnover × ${gf}`;
      break;
    }
    case 'LPO_FIN': {
      const p = { A: 0.7, B: 0.6, C: 0.5, D: 0.4, E: 0 }[grade];
      const cv = application.contractValue || 0;
      limit = cv * p;
      basis = cv ? `${pct(p)} of contract / LPO value (${omr(cv)})` : 'Contract value required';
      break;
    }
    case 'POS_MCA': {
      const monthly = (data.POS && data.POS.avgMonthlyCardSales) || 0;
      limit = monthly * 1.5 * gf;
      basis = `1.5 months of card settlements (${omr(monthly)}/month) × grade factor ${gf}`;
      break;
    }
    default:
      limit = 0;
  }
  const max = Math.min(Math.max(0, limit), bankProduct.maxAmount);
  const recommended = max < bankProduct.minAmount ? 0 : Math.floor(max / 500) * 500;
  return { recommended, basis };
}

// ---------- main ----------
/**
 * @param {object} input
 *  company       – company row
 *  data          – { BANK_STATEMENTS, VAT, BUREAU, TRADE, POS } payloads (any may be missing)
 *  history       – platform behaviour { facilities, instalmentsPaid, latePayments }
 *  bank          – { base_rate, config }
 *  application   – { productCode, amount (nullable for pre-qualification), tenorMonths, contractValue, structure }
 *  program       – supply-chain programme row (+ remaining) when relevant
 *  invoices      – invoice rows attached to the application
 *  duplicateInvoices – invoice ids already financed elsewhere (from registry)
 */
function score(input) {
  const { company, data = {}, history, bank, application, program, invoices = [], duplicateInvoices = [] } = input;
  const config = bank.config;
  const policy = config.policy;
  const sc = config.scorecard;
  const product = BY_CODE[application.productCode];
  if (!product) throw new Error(`Unknown product ${application.productCode}`);
  const bankProduct = config.products[product.code];

  const m = deriveMetrics(input);
  const blocks = [
    cashflowBlock(m, data),
    taxBlock(m, data),
    bureauBlock(m, data),
    tradeBlock(m, data),
    profileBlock(m, company),
    behaviourBlock(history),
  ];
  for (const b of blocks) b.weight = sc.weights[b.key] ?? 0;
  const totalW = sum(blocks.map((b) => b.weight));
  let smeScore = sum(blocks.map((b) => b.score * b.weight)) / totalW;

  // Supply-chain products: blend in anchor credit strength
  let anchorUplift = null;
  if (product.requiresProgram && program && program.anchor_rating) {
    const a = ANCHOR_SCORE[program.anchor_rating] ?? 70;
    const blended = 0.6 * smeScore + 0.4 * a;
    anchorUplift = { anchorRating: program.anchor_rating, anchorScore: a, smeScore: round(smeScore, 1), blended: round(blended, 1) };
    smeScore = blended;
  }
  const finalScore = round(smeScore, 1);
  const grade = gradeFor(finalScore, sc.gradeCutoffs);
  const pd = scoreToPd(finalScore);

  // Pricing
  const baseRate = bank.base_rate;
  const gradeSpread = anchorUplift ? round(sc.gradeSpreads[grade] * 0.3, 2) : sc.gradeSpreads[grade];
  const productSpread = program ? program.spread : bankProduct.productSpread;
  const rate = round(baseRate + gradeSpread + productSpread, 2);
  const structure = application.structure || 'CONVENTIONAL';
  const pricing = {
    baseRate, gradeSpread, productSpread, rate,
    rateLabel: structure === 'ISLAMIC' ? 'Profit rate p.a.' : 'Interest rate p.a.',
    processingFeePct: bankProduct.processingFeePct,
  };

  const limit = computeLimit({ product, m, grade, rate, bankProduct, policy, program, invoices, application, data });

  // Amount & affordability
  const amount = application.amount ?? limit.recommended;
  const tenor = application.tenorMonths || bankProduct.minTenor;
  let instalment = null;
  if (product.repayment === 'AMORTISING') instalment = annuity(amount, rate, tenor);
  else if (product.repayment === 'REVOLVING') instalment = (amount * rate) / 100 / 12;
  else if (product.repayment === 'SALES_SPLIT') instalment = (amount * (1 + (rate / 100) * (tenor / 12))) / tenor;
  if (instalment !== null && m.cfads !== undefined) {
    const debt = (m.monthlyObligations || 0) + instalment;
    m.dscrProForma = debt ? round(m.cfads / debt, 2) : null;
  }

  // Policy flags
  const flags = [];
  const hard = (code, message) => flags.push({ code, severity: 'HARD', message });
  const soft = (code, message) => flags.push({ code, severity: 'SOFT', message });
  for (const src of product.requiredData) {
    if (!data[src]) hard('DATA_MISSING_' + src, `Required data source not connected: ${src.replace('_', ' ').toLowerCase()}`);
  }
  if (data.BUREAU) {
    if (data.BUREAU.defaults > 0) hard('BUREAU_DEFAULT', 'Default / write-off recorded in credit bureau');
    if (data.BUREAU.maxDpd12m > policy.maxDpd12m) hard('DPD_OVER_POLICY', `Max DPD ${data.BUREAU.maxDpd12m} days exceeds policy (${policy.maxDpd12m})`);
    if (data.BUREAU.score < policy.minBureauScore) hard('BUREAU_BELOW_MIN', `Bureau score ${data.BUREAU.score} below policy minimum ${policy.minBureauScore}`);
    if (data.BUREAU.enquiries6m >= 6) soft('HIGH_ENQUIRIES', `${data.BUREAU.enquiries6m} credit enquiries in 6 months`);
  }
  if (m.businessAgeYears < policy.minBusinessAgeYears) hard('BUSINESS_AGE_BELOW_MIN', `Business age ${m.businessAgeYears} yrs below policy (${policy.minBusinessAgeYears})`);
  if ((policy.excludedSectors || []).includes(company.sector)) hard('SECTOR_EXCLUDED', `Sector "${company.sector}" excluded by bank policy`);
  if (m.bouncedCheques12m > policy.maxBouncedCheques) hard('BOUNCED_OVER_POLICY', `${m.bouncedCheques12m} returned cheques exceeds policy (${policy.maxBouncedCheques})`);
  if (GRADES.indexOf(grade) > GRADES.indexOf(bankProduct.minGrade)) hard('GRADE_BELOW_PRODUCT_MIN', `Grade ${grade} below product minimum ${bankProduct.minGrade}`);
  if (duplicateInvoices.length) hard('DUPLICATE_INVOICE', `${duplicateInvoices.length} invoice(s) already registered for financing on the platform`);
  if (product.code === 'TERM_LOAN' && m.dscrProForma !== undefined && m.dscrProForma < policy.minDSCR) {
    if (limit.recommended > 0) soft('DSCR_AT_REQUESTED', `Pro-forma DSCR ${m.dscrProForma}x at requested amount is below policy ${policy.minDSCR}x – counter-offer at ${omr(limit.recommended)}`);
    else hard('DSCR_BELOW_MIN', `Cash flow cannot service any new debt at DSCR ${policy.minDSCR}x (pro-forma ${m.dscrProForma}x)`);
  }
  if (m.topBuyerConcentration > policy.maxBuyerConcentration) soft('HIGH_CONCENTRATION', `Top buyer = ${pct(m.topBuyerConcentration)} of sales`);
  if (m.vatToBankRatio !== undefined && m.vatToBankRatio !== null && (m.vatToBankRatio < 0.7 || m.vatToBankRatio > 1.3)) {
    soft('VAT_INCONSISTENCY', `VAT turnover is ${round(m.vatToBankRatio, 2)}x bank inflows – verify under/over-reporting`);
  }
  if (m.vatLateFilings >= 2) soft('LATE_VAT_FILINGS', `${m.vatLateFilings} late VAT filings`);
  if (!data.TRADE && ['INVOICE_FIN', 'REVERSE_FACTORING'].includes(product.code)) soft('DATA_MISSING_TRADE', 'Trade data not connected – buyer analysis limited');
  if (application.amount && limit.recommended < application.amount) {
    soft('AMOUNT_ABOVE_LIMIT', `Requested ${omr(application.amount)} exceeds recommended limit ${omr(limit.recommended)}`);
  }
  if (grade === 'D') soft('GRADE_D', 'Grade D – manual review and mitigants required');

  const hasHard = flags.some((f) => f.severity === 'HARD');
  const hasSoft = flags.some((f) => f.severity === 'SOFT');
  const recommendation = hasHard || grade === 'E' || limit.recommended === 0 ? 'DECLINE' : hasSoft ? 'REFER' : 'APPROVE';
  const recommendedAmount = recommendation === 'DECLINE' ? 0 : Math.min(amount, limit.recommended);

  // Reason codes (weighted contribution)
  const all = [];
  for (const b of blocks) {
    if (!b.available) continue;
    const fw = sum(b.factors.map((f) => f.weight));
    for (const f of b.factors) all.push({ ...f, block: b.label, w: (b.weight * f.weight) / fw });
  }
  const negative = all.filter((f) => f.impact === 'NEGATIVE')
    .sort((a, b) => (100 - b.score) * b.w - (100 - a.score) * a.w).slice(0, 5)
    .map(({ code, message, display, block: blk }) => ({ code, message, value: display, block: blk }));
  const positive = all.filter((f) => f.impact === 'POSITIVE')
    .sort((a, b) => b.score * b.w - a.score * a.w).slice(0, 4)
    .map(({ code, message, display, block: blk }) => ({ code, message, value: display, block: blk }));
  for (const b of blocks.filter((x) => !x.available)) {
    negative.push({ code: 'NO_DATA_' + b.key.toUpperCase(), message: `${b.label}: no data – conservative neutral score applied`, value: 'n/a', block: b.label });
  }

  const ead = recommendedAmount || amount || 0;
  const expectedLoss = ead * pd * product.lgd * Math.max(tenor / 12, 0.25);
  const riskAdjustedReturn = ead * ((rate - baseRate) / 100) * Math.max(tenor / 12, 0.25) - expectedLoss;

  return {
    modelVersion: MODEL_VERSION,
    scoredAt: new Date().toISOString(),
    score: finalScore,
    grade,
    pd: round(pd, 4),
    lgd: product.lgd,
    blocks,
    anchorUplift,
    metrics: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'number' ? round(v, 3) : v])),
    limit,
    pricing,
    instalment: instalment === null ? null : round(instalment, 2),
    flags,
    reasons: { negative, positive },
    recommendation,
    recommendedAmount,
    expectedLoss: round(expectedLoss, 2),
    riskAdjustedReturn: round(riskAdjustedReturn, 2),
  };
}

module.exports = { score, deriveMetrics, scoreToPd, gradeFor, annuity, pvAnnuity, SECTOR_RISK, SECTORS, MODEL_VERSION, GRADES };
