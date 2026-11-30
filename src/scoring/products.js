'use strict';

/**
 * Master product catalogue. Each partner bank switches products on/off and
 * overrides commercial parameters in its own config (see defaultBankConfig).
 *
 * repayment:
 *   BULLET      – single repayment at maturity (self-liquidating on invoice/contract payment)
 *   REVOLVING   – monthly profit/interest, principal at line expiry
 *   AMORTISING  – equal monthly instalments
 *   SALES_SPLIT – repaid as a % of daily card settlements (estimated monthly)
 */
const PRODUCTS = [
  {
    code: 'INVOICE_FIN',
    name: 'Invoice Financing',
    category: 'Receivables',
    tagline: 'Unlock cash tied up in invoices to government & corporate buyers',
    description:
      'Advance of up to 90% against approved invoices. Repaid automatically when the buyer pays. Invoices are registered in the platform-wide invoice registry to prevent double financing.',
    repayment: 'BULLET',
    requiredData: ['BANK_STATEMENTS', 'BUREAU'],
    requiresInvoices: true,
    requiresProgram: false,
    islamicStructure: 'Wakala / Murabaha on receivables',
    lgd: 0.4,
  },
  {
    code: 'VAT_WC',
    name: 'VAT-Based Working Capital Line',
    category: 'Working Capital',
    tagline: 'Revolving line sized from your VAT-declared turnover',
    description:
      'A revolving working capital line of up to 25% of VAT-declared annual turnover, underwritten from tax-authority filings and bank-statement cash flow.',
    repayment: 'REVOLVING',
    requiredData: ['BANK_STATEMENTS', 'BUREAU', 'VAT'],
    requiresInvoices: false,
    requiresProgram: false,
    islamicStructure: 'Commodity Murabaha (Tawarruq) revolving line',
    lgd: 0.55,
  },
  {
    code: 'REVERSE_FACTORING',
    name: 'Supplier Finance (Reverse Factoring)',
    category: 'Supply Chain',
    tagline: 'Early payment on invoices approved by your anchor buyer',
    description:
      'Get paid early on invoices your anchor buyer has confirmed. Priced off the anchor buyer\'s credit strength, not just your own.',
    repayment: 'BULLET',
    requiredData: ['BANK_STATEMENTS', 'BUREAU'],
    requiresInvoices: true,
    requiresProgram: true,
    islamicStructure: 'Wakala bil Istithmar',
    lgd: 0.25,
  },
  {
    code: 'DEALER_FIN',
    name: 'Dealer & Distributor Finance',
    category: 'Supply Chain',
    tagline: 'Finance stock purchases from your anchor supplier',
    description:
      'Inventory finance for onboarded distributors of an anchor manufacturer. Limit sized from purchase history with the anchor.',
    repayment: 'BULLET',
    requiredData: ['BANK_STATEMENTS', 'BUREAU', 'TRADE'],
    requiresInvoices: false,
    requiresProgram: true,
    islamicStructure: 'Murabaha',
    lgd: 0.4,
  },
  {
    code: 'TERM_LOAN',
    name: 'SME Term Loan',
    category: 'Term Finance',
    tagline: 'Finance capex, fit-out and expansion over 1–5 years',
    description:
      'Amortising term finance sized on debt-service coverage from verified cash flow.',
    repayment: 'AMORTISING',
    requiredData: ['BANK_STATEMENTS', 'BUREAU', 'VAT'],
    requiresInvoices: false,
    requiresProgram: false,
    islamicStructure: 'Diminishing Musharaka / Ijara',
    lgd: 0.45,
  },
  {
    code: 'LPO_FIN',
    name: 'Government Contract & LPO Financing',
    category: 'Contract Finance',
    tagline: 'Mobilisation finance against awarded contracts and LPOs',
    description:
      'Finance up to 70% of an awarded government or corporate contract / LPO to fund execution.',
    repayment: 'BULLET',
    requiredData: ['BANK_STATEMENTS', 'BUREAU'],
    requiresInvoices: false,
    requiresProgram: false,
    requiresContract: true,
    islamicStructure: 'Istisna\'a / Murabaha',
    lgd: 0.4,
  },
  {
    code: 'POS_MCA',
    name: 'Merchant Cash Advance (POS)',
    category: 'Merchant',
    tagline: 'Advance repaid as a share of your daily card sales',
    description:
      'Short-term advance for retail, F&B and hospitality merchants, repaid automatically from card-acquiring settlements.',
    repayment: 'SALES_SPLIT',
    requiredData: ['BANK_STATEMENTS', 'BUREAU', 'POS'],
    requiresInvoices: false,
    requiresProgram: false,
    islamicStructure: 'Murabaha with sales-linked repayment',
    lgd: 0.6,
  },
];

const BY_CODE = Object.fromEntries(PRODUCTS.map((p) => [p.code, p]));

const DATA_SOURCES = {
  BANK_STATEMENTS: { label: 'Bank statements (12 months)', provider: 'Open Banking aggregator' },
  VAT: { label: 'VAT returns', provider: 'Tax Authority e-services' },
  BUREAU: { label: 'Credit bureau report', provider: 'Credit bureau (Mala\'a)' },
  TRADE: { label: 'Trade & buyer data', provider: 'E-invoicing / ERP connector' },
  POS: { label: 'POS card settlements', provider: 'Card acquirer' },
};

function defaultBankConfig(overrides = {}) {
  const products = {
    INVOICE_FIN:       { enabled: true, minAmount: 5000,  maxAmount: 500000, minTenor: 1,  maxTenor: 6,  productSpread: 0.0,  processingFeePct: 0.75, minGrade: 'D' },
    VAT_WC:            { enabled: true, minAmount: 10000, maxAmount: 750000, minTenor: 6,  maxTenor: 12, productSpread: 0.5,  processingFeePct: 1.0,  minGrade: 'C' },
    REVERSE_FACTORING: { enabled: true, minAmount: 1000,  maxAmount: 1000000, minTenor: 1, maxTenor: 6,  productSpread: 0.0,  processingFeePct: 0.25, minGrade: 'D' },
    DEALER_FIN:        { enabled: true, minAmount: 5000,  maxAmount: 400000, minTenor: 1,  maxTenor: 6,  productSpread: 0.25, processingFeePct: 0.5,  minGrade: 'C' },
    TERM_LOAN:         { enabled: true, minAmount: 20000, maxAmount: 1500000, minTenor: 12, maxTenor: 60, productSpread: 0.75, processingFeePct: 1.0, minGrade: 'C' },
    LPO_FIN:           { enabled: true, minAmount: 10000, maxAmount: 800000, minTenor: 3,  maxTenor: 12, productSpread: 1.0,  processingFeePct: 1.0,  minGrade: 'C' },
    POS_MCA:           { enabled: true, minAmount: 3000,  maxAmount: 150000, minTenor: 3,  maxTenor: 12, productSpread: 2.0,  processingFeePct: 1.5,  minGrade: 'C' },
  };
  const base = {
    products,
    policy: {
      minBusinessAgeYears: 1,
      minBureauScore: 500,
      maxDpd12m: 30,
      maxBouncedCheques: 3,
      minDSCR: 1.25,
      maxBuyerConcentration: 0.85,
      excludedSectors: [],
      autoApproveGrades: ['A'],
      autoApproveMaxAmount: 50000,
    },
    scorecard: {
      weights: { cashflow: 0.30, tax: 0.20, bureau: 0.20, trade: 0.15, profile: 0.10, behaviour: 0.05 },
      gradeCutoffs: { A: 80, B: 70, C: 60, D: 50 },
      gradeSpreads: { A: 1.5, B: 2.5, C: 3.75, D: 5.5, E: 8.0 },
    },
  };
  return deepMerge(base, overrides);
}

function deepMerge(target, src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return src === undefined ? target : src;
  const out = Array.isArray(target) ? [...target] : { ...target };
  for (const [k, v] of Object.entries(src)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && target && typeof target[k] === 'object'
      ? deepMerge(target[k], v)
      : v;
  }
  return out;
}

module.exports = { PRODUCTS, BY_CODE, DATA_SOURCES, defaultBankConfig, deepMerge };
