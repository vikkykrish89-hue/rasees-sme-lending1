'use strict';
/**
 * Anchor ERP connectors – pull approved, unpaid supplier invoices (payables) from an
 * anchor corporate's ERP so its suppliers can be offered early payment.
 *
 *  - SAP S/4HANA: OData service API_SUPPLIERINVOICE_PROCESS_SRV, entity A_SupplierInvoice.
 *    Live when the connector config has baseUrl + username and SAP_PASSWORD_<CONNECTOR_ID>
 *    is set in the environment; otherwise a sandbox returns the same OData shape.
 *    Field names follow the standard service; confirm them, and the supplier-ID mapping,
 *    against the anchor's system during onboarding.
 *  - CSV: any ERP export (SAP, Oracle, Odoo, Dynamics, Tally…). Columns are mapped to the
 *    platform's schema by synonyms, or by the AI mapper when headers are unusual.
 */

const FIELDS = ['supplierId', 'invoiceNo', 'amount', 'issueDate', 'dueDate', 'currency', 'status'];
const SYNONYMS = {
  supplierId: ['supplier', 'supplierid', 'supplier id', 'vendor', 'vendorid', 'vendor id', 'vendor code', 'invoicingparty', 'lifnr', 'supplier cr', 'vendor cr', 'cr'],
  invoiceNo: ['invoice', 'invoiceno', 'invoice no', 'invoice number', 'reference', 'supplierinvoiceidbyinvcgparty', 'xblnr', 'doc ref', 'bill no'],
  amount: ['amount', 'gross amount', 'invoicegrossamount', 'total', 'invoice amount', 'value', 'wrbtr', 'amount omr'],
  issueDate: ['date', 'invoice date', 'documentdate', 'issue date', 'bldat', 'posting date'],
  dueDate: ['due', 'due date', 'net due date', 'payment due', 'faedt', 'maturity'],
  currency: ['currency', 'documentcurrency', 'curr', 'waers'],
  status: ['status', 'payment status', 'approval', 'approved', 'block', 'paymentblockingreason'],
};

const norm = (h) => String(h || '').trim().toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ');

function heuristicMapping(headers) {
  const map = {};
  for (const f of FIELDS) {
    const hit = headers.find((h) => SYNONYMS[f].includes(norm(h)) || SYNONYMS[f].includes(norm(h).replace(/ /g, '')));
    if (hit) map[f] = hit;
  }
  return map;
}

/** Minimal RFC-4180 CSV parser (quotes, commas, newlines in quotes). */
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  if (!rows.length) return { headers: [], records: [] };
  const headers = rows[0].map((h) => h.trim());
  return { headers, records: rows.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()]))) };
}

function toIsoDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  const sap = s.match(/^\/Date\((\d+)\)\/$/);
  if (sap) return new Date(Number(sap[1])).toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/); // Oman/GCC exports are day-first
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return null;
}
const toAmount = (v) => { const n = Number(String(v ?? '').replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? n : NaN; };

/** Normalise CSV records with a column mapping into payables. */
function payablesFromCsv(records, mapping) {
  return records.map((r, i) => {
    const get = (f) => (mapping[f] ? r[mapping[f]] : undefined);
    const status = norm(get('status'));
    return {
      line: i + 2,
      supplierId: String(get('supplierId') || '').trim(),
      invoiceNo: String(get('invoiceNo') || '').trim(),
      amount: toAmount(get('amount')),
      issueDate: toIsoDate(get('issueDate')),
      dueDate: toIsoDate(get('dueDate')),
      currency: String(get('currency') || 'OMR').trim().toUpperCase() || 'OMR',
      approved: !status || ['approved', 'released', 'open', 'posted', 'ok', 'yes', ''].includes(status),
    };
  });
}

// ------------------------------------------------------------------ SAP S/4HANA
const addDays = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d; };
const odataDate = (d) => `/Date(${d.getTime()})/`;

function sapSandbox() {
  // Same shape as API_SUPPLIERINVOICE_PROCESS_SRV/A_SupplierInvoice (subset).
  const mk = (id, party, ref, amount, issued, due, block = '') => ({
    SupplierInvoice: id, FiscalYear: String(new Date().getUTCFullYear()), InvoicingParty: party,
    SupplierInvoiceIDByInvcgParty: ref, InvoiceGrossAmount: amount.toFixed(3), DocumentCurrency: 'OMR',
    DocumentDate: odataDate(addDays(issued)), NetPaymentDueDate: odataDate(addDays(due)), PaymentBlockingReason: block,
  });
  return { d: { results: [
    mk('5105600101', '100234', 'SPE-INV-0460', 41250, -6, 84),
    mk('5105600102', '100234', 'SPE-INV-0466', 18900, -2, 88),
    mk('5105600103', '100877', 'AW-2026-1250', 26400, -9, 81),
    mk('5105600104', '100999', 'GLX-7781', 12300, -4, 56),
    mk('5105600105', '100234', 'SPE-INV-0467', 9750, -1, 89, 'R'),
  ] } };
}

async function fetchSapPayables(connector) {
  const cfg = connector.config || {};
  const password = process.env[`SAP_PASSWORD_${connector.id}`];
  let body;
  let live = false;
  if (cfg.baseUrl && cfg.username && password) {
    live = true;
    const url = `${cfg.baseUrl.replace(/\/$/, '')}/sap/opu/odata/sap/API_SUPPLIERINVOICE_PROCESS_SRV/A_SupplierInvoice?$format=json&$top=500`;
    const res = await fetch(url, { headers: { Authorization: 'Basic ' + Buffer.from(`${cfg.username}:${password}`).toString('base64'), Accept: 'application/json' } });
    if (!res.ok) throw Object.assign(new Error(`SAP returned ${res.status}`), { status: 502 });
    body = await res.json();
  } else body = sapSandbox();
  const results = (body.d && body.d.results) || [];
  return {
    live,
    payables: results.map((r, i) => ({
      line: i + 1,
      erpRef: `${r.SupplierInvoice}/${r.FiscalYear}`,
      supplierId: String(r.InvoicingParty || '').trim(),
      invoiceNo: String(r.SupplierInvoiceIDByInvcgParty || r.SupplierInvoice).trim(),
      amount: toAmount(r.InvoiceGrossAmount),
      issueDate: toIsoDate(r.DocumentDate),
      dueDate: toIsoDate(r.NetPaymentDueDate),
      currency: r.DocumentCurrency || 'OMR',
      approved: !r.PaymentBlockingReason,
    })),
  };
}

module.exports = { FIELDS, parseCsv, heuristicMapping, payablesFromCsv, fetchSapPayables, toIsoDate };
