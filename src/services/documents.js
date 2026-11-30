'use strict';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (x) => 'OMR ' + Number(x).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

const REPAYMENT_TEXT = {
  BULLET: 'Single repayment at maturity from the proceeds of the financed receivable / contract.',
  REVOLVING: 'Monthly profit/interest payments; principal repayable at expiry of the line (renewable subject to annual review).',
  AMORTISING: 'Equal monthly instalments of principal and profit/interest.',
  SALES_SPLIT: 'Repaid from a fixed share of daily card settlements; estimated monthly amount shown.',
};

function offerLetterHtml(app, bank, company) {
  const o = app.offer;
  const islamic = o.structure === 'ISLAMIC';
  return `<!doctype html><html><head><meta charset="utf-8"><title>Offer Letter ${esc(app.ref)}</title>
<style>
 body{font-family:Georgia,serif;max-width:760px;margin:40px auto;padding:0 24px;color:#1b1b1b;line-height:1.5}
 header{border-bottom:4px solid ${esc(bank.color)};padding-bottom:12px;margin-bottom:24px;display:flex;justify-content:space-between;align-items:flex-end}
 h1{font-size:22px;margin:0;color:${esc(bank.color)}} h2{font-size:16px;margin-top:28px}
 table{width:100%;border-collapse:collapse;margin:12px 0} td{padding:7px 10px;border:1px solid #ddd;vertical-align:top}
 td:first-child{width:38%;background:#f6f6f4;font-weight:bold}
 .muted{color:#666;font-size:13px} .sig{display:flex;gap:40px;margin-top:48px} .sig div{flex:1;border-top:1px solid #333;padding-top:6px;font-size:13px}
 .stamp{display:inline-block;border:2px solid ${esc(bank.color)};color:${esc(bank.color)};padding:2px 10px;font-family:sans-serif;font-size:12px;letter-spacing:1px}
 @media print{.noprint{display:none}}
</style></head><body>
<header><div><h1>${esc(bank.name)}</h1><div class="muted">SME Banking · Generated via Raseed platform</div></div>
<div class="muted" style="text-align:right">Ref: ${esc(app.ref)}<br>Date: ${new Date().toISOString().slice(0, 10)}</div></header>
<p>To: <strong>${esc(company.name)}</strong><br>CR No. ${esc(company.cr_number)} · ${esc(company.city)}, Sultanate of Oman</p>
<p>Dear Sir/Madam,</p>
<p><strong>Re: Offer of ${islamic ? 'Shari\'a-compliant ' : ''}${esc(app.product.name)}</strong></p>
<p>We are pleased to offer the facility described below, subject to the terms and conditions set out in this letter and the bank's standard terms.</p>
<h2>1. Key terms</h2>
<table>
<tr><td>Facility</td><td>${esc(app.product.name)}${islamic ? ` – structured as <em>${esc(o.islamicStructure)}</em>` : ''}</td></tr>
<tr><td>Amount</td><td>${money(o.amount)}</td></tr>
<tr><td>Tenor</td><td>${o.tenorMonths} month(s)</td></tr>
<tr><td>${esc(o.rateLabel)}</td><td>${o.rate.toFixed(2)}%${islamic ? ' (expressed as an annualised profit rate for comparison purposes)' : ''}</td></tr>
<tr><td>Repayment</td><td>${esc(REPAYMENT_TEXT[o.repayment])}${o.instalment ? `<br>Indicative monthly amount: ${money(o.instalment)}` : ''}</td></tr>
<tr><td>Total repayable (indicative)</td><td>${money(o.totalRepayable)}</td></tr>
<tr><td>Processing fee</td><td>${money(o.processingFee)}</td></tr>
${app.purpose ? `<tr><td>Purpose</td><td>${esc(app.purpose)}</td></tr>` : ''}
${app.invoices && app.invoices.length ? `<tr><td>Financed invoices</td><td>${app.invoices.map((i) => `${esc(i.invoice_no)} – ${esc(i.buyer_name)} – ${money(i.amount)} (due ${esc(i.due_date)})`).join('<br>')}</td></tr>` : ''}
${app.program ? `<tr><td>Programme</td><td>${esc(app.program.name)}</td></tr>` : ''}
<tr><td>Offer valid until</td><td>${esc(o.validUntil)}</td></tr>
</table>
<h2>2. Conditions precedent</h2>
<ul>${o.conditions.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
<h2>3. Data & consent</h2>
<p class="muted">This offer was prepared using data you consented to share via the Raseed platform (bank statements, tax filings, credit bureau and trade data). The credit decision was taken by ${esc(bank.name)}${app.decision && app.decision.by ? ` (${esc(app.decision.by)})` : ''}.</p>
<div class="sig"><div>For and on behalf of ${esc(bank.name)}</div><div>Accepted by ${esc(company.name)}</div></div>
<p style="margin-top:32px"><span class="stamp">${esc(app.status.replace('_', ' '))}</span></p>
<p class="noprint" style="margin-top:24px"><button onclick="window.print()">Print / Save as PDF</button></p>
</body></html>`;
}

module.exports = { offerLetterHtml };
