'use strict';
/**
 * Bank loan management system (LMS / core banking) connector.
 *
 *  - pushFacility: books a disbursed facility in the bank's LMS and returns its account number.
 *  - fetchRepayments: pulls repayment events booked in the LMS since the last sync, so Raseed's
 *    portfolio view, DPD and early-warning signals stay in step with the bank's book.
 *
 * Modes, set per bank in its configuration (integrations.lms):
 *  - sandbox (default): a simulated LMS. Instalments are paid on their due date, except for
 *    borrowers with weak conduct, who pay late or partly, so the portfolio shows realistic arrears.
 *  - live: { mode: 'live', baseUrl } plus LMS_TOKEN_<BANK_ID> in the environment.
 *    POST {baseUrl}/loans and GET {baseUrl}/repayments?since=… are a neutral REST contract;
 *    each bank's adapter (Temenos, Finastra, Oracle FLEXCUBE, in-house) maps to it.
 */
const crypto = require('crypto');

function liveCfg(bank) {
  const cfg = (bank.config.integrations && bank.config.integrations.lms) || {};
  if (cfg.mode !== 'live') return null;
  const token = process.env[`LMS_TOKEN_${bank.id}`];
  if (!cfg.baseUrl || !token) throw Object.assign(new Error('Live LMS is not configured for this bank'), { status: 503 });
  return { base: cfg.baseUrl.replace(/\/$/, ''), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' } };
}

async function pushFacility(bank, facility) {
  const live = liveCfg(bank);
  if (!live) {
    const n = crypto.createHash('sha256').update(facility.ref).digest('hex').slice(0, 8).toUpperCase();
    return { accountNo: `${bank.id}-LN-${n}`, mode: 'sandbox' };
  }
  const res = await fetch(`${live.base}/loans`, {
    method: 'POST', headers: live.headers,
    body: JSON.stringify({
      externalRef: facility.ref, customerCr: facility.crNumber, product: facility.product_code, structure: facility.structure,
      principal: facility.principal, rate: facility.rate, tenorMonths: facility.tenor_months,
      disbursedAt: facility.disbursed_at, schedule: facility.schedule.map(({ no, dueDate, principal, profit, total }) => ({ no, dueDate, principal, profit, total })),
    }),
  });
  if (!res.ok) throw Object.assign(new Error(`LMS returned ${res.status}`), { status: 502 });
  const out = await res.json();
  return { accountNo: out.accountNo || out.account_no, mode: 'live' };
}

/**
 * @param facilities active facilities (with schedule, repayments, profile of the company)
 * @returns {Promise<Array<{facilityId, amount, paidAt, reference}>>} new repayment events
 */
async function fetchRepayments(bank, facilities, today = new Date().toISOString().slice(0, 10)) {
  const live = liveCfg(bank);
  if (live) {
    const since = facilities.reduce((m, f) => (f.lms_synced_at && f.lms_synced_at < m ? f.lms_synced_at : m), today);
    const res = await fetch(`${live.base}/repayments?since=${encodeURIComponent(since)}`, { headers: live.headers });
    if (!res.ok) throw Object.assign(new Error(`LMS returned ${res.status}`), { status: 502 });
    const rows = await res.json();
    const byAcct = Object.fromEntries(facilities.map((f) => [f.lms_account_no, f.id]));
    return rows.filter((r) => byAcct[r.accountNo]).map((r) => ({ facilityId: byAcct[r.accountNo], amount: Number(r.amount), paidAt: String(r.valueDate).slice(0, 10), reference: r.reference }));
  }
  // Sandbox: settle every instalment due up to today, as the borrower's conduct allows.
  const events = [];
  for (const f of facilities) {
    const weak = f.profile === 'weak';
    for (const e of f.schedule) {
      const due = Math.round((e.total - e.paid) * 1000) / 1000;
      if (due <= 0.001 || e.dueDate > today) continue;
      if (weak && e.no % 2 === 0) continue; // misses every other instalment
      const paidAt = weak ? addDays(e.dueDate, 12) : e.dueDate;
      if (paidAt > today) continue;
      events.push({ facilityId: f.id, amount: due, paidAt, reference: `LMS-${f.lms_account_no || f.ref}-${e.no}` });
    }
  }
  return events;
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

module.exports = { pushFacility, fetchRepayments };
