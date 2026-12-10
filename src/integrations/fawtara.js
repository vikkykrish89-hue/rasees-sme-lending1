'use strict';
/**
 * Fawtara – Oman Tax Authority e-invoicing.
 *
 * Verifies that an invoice offered for financing was really issued (cleared) through
 * Fawtara, with matching seller, number and amount. A cleared e-invoice is much
 * stronger evidence than a PDF, so it lifts the advance rate in the scorecard and
 * closes the main fraud route in receivables finance (fake or inflated invoices).
 *
 * Modes:
 *  - sandbox (default): deterministic simulation. An invoice is "cleared" when its
 *    e-invoice UUID equals sandboxUuid(seller CR, invoice no., amount).
 *  - live: set FAWTARA_MODE=live, FAWTARA_BASE_URL and FAWTARA_TOKEN. The request and
 *    response shapes below are placeholders until the Tax Authority's published
 *    API specification and onboarding credentials are available.
 */
const crypto = require('crypto');

const mode = () => (process.env.FAWTARA_MODE === 'live' ? 'live' : 'sandbox');

function sandboxUuid(sellerCr, invoiceNo, amount) {
  const h = crypto.createHash('sha256').update(`fawtara|${sellerCr}|${String(invoiceNo).trim().toUpperCase()}|${Number(amount).toFixed(3)}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @returns {Promise<{status:'CLEARED'|'NOT_FOUND'|'MISMATCH'|'INVALID', message:string, mode:string}>}
 */
async function verifyInvoice({ sellerCr, invoiceNo, amount, uuid }) {
  if (!uuid) return { status: 'NOT_FOUND', mode: mode(), message: 'No e-invoice UUID on this invoice. Ask the issuer for the Fawtara e-invoice (UUID / QR code).' };
  if (!UUID_RE.test(uuid)) return { status: 'INVALID', mode: mode(), message: 'The e-invoice UUID is not in a valid format.' };
  if (mode() === 'live') {
    const base = process.env.FAWTARA_BASE_URL;
    if (!base || !process.env.FAWTARA_TOKEN) throw Object.assign(new Error('Fawtara live mode is not configured'), { status: 503 });
    const res = await fetch(`${base.replace(/\/$/, '')}/invoices/${encodeURIComponent(uuid)}`, {
      headers: { Authorization: `Bearer ${process.env.FAWTARA_TOKEN}`, Accept: 'application/json' },
    });
    if (res.status === 404) return { status: 'NOT_FOUND', mode: 'live', message: 'No cleared e-invoice with this UUID.' };
    if (!res.ok) throw Object.assign(new Error(`Fawtara returned ${res.status}`), { status: 502 });
    const inv = await res.json();
    const ok = String(inv.sellerCr || inv.seller_cr) === String(sellerCr)
      && String(inv.invoiceNumber || inv.invoice_number).trim().toUpperCase() === String(invoiceNo).trim().toUpperCase()
      && Math.abs(Number(inv.totalAmount || inv.total_amount) - Number(amount)) < 0.001;
    return ok ? { status: 'CLEARED', mode: 'live', message: 'Cleared e-invoice matches seller, number and amount.' }
      : { status: 'MISMATCH', mode: 'live', message: 'A cleared e-invoice exists but seller, number or amount differ.' };
  }
  const expected = sandboxUuid(sellerCr, invoiceNo, amount);
  if (uuid.toLowerCase() === expected) return { status: 'CLEARED', mode: 'sandbox', message: 'Cleared e-invoice matches seller, number and amount.' };
  return { status: 'MISMATCH', mode: 'sandbox', message: 'The UUID does not match a cleared e-invoice with this seller, number and amount.' };
}

module.exports = { verifyInvoice, sandboxUuid, mode };
