'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/scoring/engine');
const { defaultBankConfig } = require('../src/scoring/products');
const integrations = require('../src/services/integrations');

const NOW = new Date('2026-11-30T00:00:00Z');
const bank = { base_rate: 5.5, config: defaultBankConfig() };
const company = (profile, extra = {}) => ({ cr_number: { strong: '1111111', average: '2222222', weak: '3333333', startup: '4444444' }[profile], name: 'Test Co', sector: 'Trading', established_year: 2015, riyada_card: 1, owner_bureau_score: 720, profile, ...extra });
const dataFor = (c, types = ['BANK_STATEMENTS', 'VAT', 'BUREAU', 'TRADE']) => Object.fromEntries(types.map((t) => [t, integrations.fetchSource(t, c, NOW)]));
const run = (c, app, extra = {}) => engine.score({ company: c, data: dataFor(c), bank, application: app, now: NOW, ...extra });

test('PD curve is monotonic and calibrated', () => {
  assert.ok(engine.scoreToPd(90) < engine.scoreToPd(70));
  assert.ok(engine.scoreToPd(70) < engine.scoreToPd(50));
  assert.ok(Math.abs(engine.scoreToPd(90) - 0.005) < 0.001);
  assert.ok(Math.abs(engine.scoreToPd(50) - 0.12) < 0.01);
});

test('grade cut-offs', () => {
  const c = { A: 80, B: 70, C: 60, D: 50 };
  assert.equal(engine.gradeFor(85, c), 'A');
  assert.equal(engine.gradeFor(70, c), 'B');
  assert.equal(engine.gradeFor(49.9, c), 'E');
});

test('annuity and PV are inverse', () => {
  const pmt = engine.annuity(100000, 9, 36);
  assert.ok(Math.abs(engine.pvAnnuity(pmt, 9, 36) - 100000) < 0.01);
});

test('strong SME scores A and is approved for a VAT line within limit', () => {
  const r = run(company('strong'), { productCode: 'VAT_WC', amount: 50000, tenorMonths: 12 });
  assert.equal(r.grade, 'A');
  assert.equal(r.recommendation, 'APPROVE');
  assert.ok(r.limit.recommended >= 50000);
  assert.equal(r.flags.length, 0);
  assert.equal(r.pricing.rate, 5.5 + 1.5 + 0.5);
});

test('weak SME triggers hard policy stops and decline', () => {
  const r = run(company('weak', { sector: 'Construction', established_year: 2022, owner_bureau_score: 560 }), { productCode: 'TERM_LOAN', amount: 200000, tenorMonths: 48 });
  assert.equal(r.recommendation, 'DECLINE');
  const codes = r.flags.map((f) => f.code);
  assert.ok(codes.includes('DPD_OVER_POLICY'));
  assert.ok(codes.includes('BOUNCED_OVER_POLICY'));
  assert.ok(r.reasons.negative.length > 0);
});

test('weak profile always scores below strong profile', () => {
  const s = run(company('strong'), { productCode: 'VAT_WC', amount: null, tenorMonths: 12 });
  const w = run(company('weak'), { productCode: 'VAT_WC', amount: null, tenorMonths: 12 });
  assert.ok(s.score > w.score + 25);
});

test('requested amount above limit produces REFER with counter-offer amount', () => {
  const r = run(company('average'), { productCode: 'VAT_WC', amount: 700000, tenorMonths: 12 });
  assert.ok(r.flags.some((f) => f.code === 'AMOUNT_ABOVE_LIMIT'));
  assert.notEqual(r.recommendation, 'APPROVE');
  if (r.recommendation === 'REFER') assert.equal(r.recommendedAmount, r.limit.recommended);
});

test('missing required data source is a hard stop', () => {
  const c = company('strong');
  const r = engine.score({ company: c, data: dataFor(c, ['BANK_STATEMENTS', 'BUREAU']), bank, application: { productCode: 'VAT_WC', amount: 50000, tenorMonths: 12 }, now: NOW });
  assert.ok(r.flags.some((f) => f.code === 'DATA_MISSING_VAT'));
  assert.equal(r.recommendation, 'DECLINE');
});

test('duplicate invoices are a hard stop', () => {
  const c = company('strong');
  const r = run(c, { productCode: 'INVOICE_FIN', amount: 10000, tenorMonths: 3 }, { invoices: [], duplicateInvoices: [{ invoiceId: 1 }] });
  assert.ok(r.flags.some((f) => f.code === 'DUPLICATE_INVOICE'));
  assert.equal(r.recommendation, 'DECLINE');
});

test('anchor uplift blends SME and anchor scores for reverse factoring', () => {
  const c = company('average');
  const program = { anchor_rating: 'A', advance_rate: 0.95, program_limit: 1e6, remaining: 1e6, spread: 1.0 };
  const invoices = [{ amount: 50000, confirmed_by_buyer: 1, buyer_rating: 'A' }];
  const r = run(c, { productCode: 'REVERSE_FACTORING', amount: 40000, tenorMonths: 3 }, { program, invoices });
  assert.ok(r.anchorUplift);
  assert.ok(r.score > r.anchorUplift.smeScore);
  assert.equal(r.limit.recommended, 47500);
  assert.equal(r.pricing.productSpread, 1.0);
});

test('bank policy: excluded sector is a hard stop', () => {
  const b = { base_rate: 5.5, config: defaultBankConfig({ policy: { excludedSectors: ['Trading'] } }) };
  const c = company('strong');
  const r = engine.score({ company: c, data: dataFor(c), bank: b, application: { productCode: 'VAT_WC', amount: 50000, tenorMonths: 12 }, now: NOW });
  assert.ok(r.flags.some((f) => f.code === 'SECTOR_EXCLUDED'));
});

test('engine is deterministic', () => {
  const a = run(company('average'), { productCode: 'TERM_LOAN', amount: 50000, tenorMonths: 24 });
  const b = run(company('average'), { productCode: 'TERM_LOAN', amount: 50000, tenorMonths: 24 });
  assert.equal(a.score, b.score);
  assert.deepEqual(a.limit, b.limit);
});
