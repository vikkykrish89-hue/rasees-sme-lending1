# Raseed – SME Lending Platform

Raseed is a white-label SME loan origination, risk-scoring and supply-chain finance platform. It plugs into partner banks: SMEs apply once and see pre-qualified offers from every bank. Banks keep full control of products, credit policy and the final decision.

> Prototype / sandbox. All external data connectors (open banking, tax authority, credit bureau, e-invoicing, card acquirer) are deterministic mocks behind real interfaces. Bank and company names in the demo data are fictional; rename them in `src/seed.js`.

## Quick start

```bash
npm install
npm run seed      # creates data/raseed.db with demo banks, SMEs, anchors and a live pipeline
npm start         # http://localhost:3000
npm test          # 27 unit, API, AI and integration tests
```

Requires Node.js ≥ 22.13 (uses the built-in `node:sqlite`). Its only runtime dependency is Express.

### Demo accounts (password `demo1234`)

| Role | Email | What to try |
|---|---|---|
| SME – strong | `khalid@alwadi.om` | Marketplace offers, live quote, instant (STP) approval, accept offer, offer letter |
| SME – Majan supplier | `aisha@soharprecision.om` | Reverse factoring on anchor-confirmed invoices |
| SME – young F&B | `maryam@dhofarfresh.om` | Connect VAT/trade data, merchant cash advance |
| SME – weak | `salim@nizwabuild.om` | See how declines are explained |
| Credit officer | `officer@gulfhorizon.bank` | Pipeline, credit review workspace, approve/counter/decline, disburse, repayments |
| Bank admin | `admin@gulfhorizon.bank` | Products & policy configuration, create supply-chain programmes |
| Islamic bank officer | `officer@alsahel.bank` | Shari'a-compliant structures, dealer finance programme |
| Anchor corporate | `treasury@majanpetro.om` | Upload approved payables, confirm supplier invoices, onboard suppliers |
| Platform admin | `admin@raseed.io` | Cross-bank overview, invoice registry, audit log |

You can also register a new SME from the login page.

## Product portfolio

| Code | Product | Limit logic | Islamic structure |
|---|---|---|---|
| `INVOICE_FIN` | Invoice financing | Advance rate by buyer quality (Gov 90%, A 85%, …), capped at 25% of turnover × grade factor | Wakala / Murabaha |
| `VAT_WC` | VAT-based working capital line | 10–25% of VAT-declared 12-month turnover by grade | Commodity Murabaha (Tawarruq) |
| `REVERSE_FACTORING` | Supplier finance | Programme advance rate × anchor-confirmed invoices, within programme headroom | Wakala bil Istithmar |
| `DEALER_FIN` | Dealer / distributor finance | 2 months of anchor purchases × grade factor | Murabaha |
| `TERM_LOAN` | SME term loan | DSCR-based: PV of affordable instalment, capped at 50% of turnover | Diminishing Musharaka / Ijara |
| `LPO_FIN` | Government contract & LPO financing | 40–70% of contract value by grade | Istisna'a / Murabaha |
| `POS_MCA` | Merchant cash advance | 1.5 months of card settlements × grade factor | Murabaha, sales-linked |

Each bank enables or disables products and sets its own amount and tenor ranges, spreads, fees and minimum grade.

## Risk scorecard (RSC-1.0) – `src/scoring/engine.js`

This is a pure, deterministic, unit-tested function. **It recommends; the bank decides.**

| Block | Default weight | Factors |
|---|---|---|
| Cash flow behaviour | 30% | inflow volatility, net cash margin, returned cheques, liquidity buffer, trend |
| Tax & turnover (VAT) | 20% | filing timeliness, YoY growth, VAT-vs-bank consistency |
| Credit bureau | 20% | bureau score, max DPD, enquiries, leverage |
| Trade & buyer quality | 15% | concentration, buyer rating, days-to-pay, dilution |
| Business & owner profile | 10% | business age, sector risk, owner bureau, Riyada card |
| Platform behaviour | 5% | repayment history on platform |

Outputs:
- Score (0–100) and grade (A–E).
- Calibrated PD and product LGD, expected loss and risk-adjusted return.
- Recommended limit with its basis.
- Risk-based price: base rate + grade spread + product or programme spread.
- Explainable reason codes.
- Policy flags. **HARD** flags lead to a decline recommendation; **SOFT** flags lead to a referral.
- Recommendation: APPROVE, REFER or DECLINE.

For supply-chain products, the anchor's rating is blended into the score (60% SME / 40% anchor).

Bank-configurable items: block weights, grade cut-offs, grade spreads, minimum bureau score, maximum DPD, maximum returned cheques, minimum DSCR, excluded sectors, buyer concentration, and the **straight-through auto-approval mandate** (grades and maximum amount).

## Workflow

```
DRAFT → UNDER_REVIEW ──► APPROVED (offer) → OFFER_ACCEPTED → DISBURSED → CLOSED
          │  ▲   └► DECLINED                  (or auto-APPROVED via STP)
          ▼  │
     INFO_REQUESTED          (SME can WITHDRAW before disbursement)
```

- **Consent-based data:** each source is connected with an explicit consent reference. Data is visible only to banks the SME applies to.
- **Invoice registry:** every invoice is fingerprinted (normalised supplier, buyer, invoice number and amount). A fingerprint locked by one bank raises a `DUPLICATE_INVOICE` hard stop at any other bank. Re-keyed duplicates such as `DUP-001` vs `dup 001` are caught.
- **Model governance:** a credit officer who overrides the model must give a justification. Every consent, score, decision, disbursement and repayment is written to the audit log.
- **Facilities:** repayment schedules are generated per product (amortising, revolving, bullet, sales-split). The platform tracks repayments, DPD, overdue status and expected loss.

## AI agents (Claude)

Raseed has two AI agents, built on the Anthropic Messages API (`src/ai/index.js`). **AI drafts and explains; it never makes or changes a credit decision.**

| Agent | Who uses it | What it does |
|---|---|---|
| **Credit memo agent** | Credit officers, on the application review page | Reads the scorecard, bank statements, VAT returns, bureau and trade data and drafts a structured credit memo: summary, cash flow, risks, mitigants, conditions and a recommendation. Stored on the application and audited; hidden from the SME. |
| **SME Copilot** | SMEs, from the "Ask Copilot" button | Answers questions in English or Arabic about offers, applications, invoices and how to improve their grade. It has 7 **read-only** tools scoped to the signed-in company and cannot submit, accept or change anything. |

Safeguards:
- Applicant-supplied text is passed as data, and the prompts say to treat it as data, never as instructions.
- Hard policy stops cannot be overridden by the memo.
- Refusals surface as clear errors.
- Every AI action is written to the audit log.

**Turning it on:** set `ANTHROPIC_API_KEY`. In Render, open the service, go to **Environment**, and add the value. Optionally set `RASEED_AI_MODEL`; it defaults to `claude-opus-5-5`. Without a key, the memo falls back to a deterministic template, and the Copilot says AI is not configured.

**Before production:** agree with partner banks and the CBO on sending SME financial data to an external AI provider. That means data residency, retention and consent wording.

## Integration agents

| Agent | Who uses it | What it does | Live setup |
|---|---|---|---|
| **Document reader** (AI) | SMEs: Invoices → "Read an invoice"; Apply → "Read LPO" | Reads a photo or PDF of an invoice, LPO/contract or CR certificate (English or Arabic) and pre-fills the form. The user checks every field before saving; nothing is saved from an extraction on its own. | `ANTHROPIC_API_KEY` |
| **Anchor ERP sync** | Anchors: ERP sync page | Pulls approved, unpaid supplier invoices from SAP S/4HANA (OData `API_SUPPLIERINVOICE_PROCESS_SRV`) or any ERP's CSV export. Each one is classified as Ready, Duplicate, Blocked, Unknown or Not-onboarded supplier, and the anchor confirms before publishing. Unusual CSV layouts are mapped by AI. | Connector `baseUrl` + `username`, and `SAP_PASSWORD_<connectorId>`. Confirm field names and vendor-code mapping with the anchor's SAP team. |
| **Fawtara e-invoice check** | SMEs: Invoices → "Verify with Fawtara" | Confirms an invoice was cleared through Oman's e-invoicing system with matching seller, number and amount. Catches fake or inflated invoices. A cleared invoice gets +5 points of advance rate. | `FAWTARA_MODE=live`, `FAWTARA_BASE_URL`, `FAWTARA_TOKEN`. The endpoint shape is a placeholder until the Tax Authority's API spec and credentials are obtained. |
| **Bank LMS sync** | Bank officers: Facilities → "Sync with LMS" | Books disbursed facilities in the bank's loan management system and pulls repayments back, so DPD and arrears are current. | Bank config `integrations.lms = { mode: 'live', baseUrl }`, plus `LMS_TOKEN_<BANK_ID>`. A per-bank adapter maps Temenos, Finastra or FLEXCUBE to the neutral REST contract in `src/integrations/lms.js`. |
| **Sales agent** (AI) | Prospects on the public sign-in page; admin: Sales leads | Answers questions from anchors, suppliers and banks, qualifies them and books 30-minute meetings (Sunday–Thursday, Muscat time) after reading the details back. With AI off, it offers a booking form instead. | `ANTHROPIC_API_KEY`. Phone calls: connect a telephony provider (e.g. Twilio, Unifonic) whose speech-to-text sends caller turns to the same agent with channel `VOICE`. Not wired yet. |

All integrations run in **sandbox mode** by default, with realistic simulated data, so the whole flow can be demonstrated before any bank, anchor or the Tax Authority grants access.

## Architecture

```
public/            Vanilla-JS single-page app (SME, bank, anchor, admin portals) – no build step
src/server.js      Express app + static hosting
src/routes/api.js  REST API with role-based access (SME, BANK_OFFICER, BANK_ADMIN, ANCHOR, PLATFORM_ADMIN)
src/services/
  lending.js       Applications, decisions, offers, registry, facilities, eligibility, dashboards
  integrations.js  Mock connectors (swap for real adapters)
  documents.js     Offer letter generation
src/ai/            AI agents: credit memo, SME Copilot, document reader, ERP column mapper, sales agent
src/integrations/  Fawtara, anchor ERP (SAP/CSV), bank LMS adapters (sandbox + live)
src/scoring/
  engine.js        Risk scorecard, limits, pricing, flags
  products.js      Product catalogue + default bank configuration
src/db.js          SQLite schema (node:sqlite)
test/              node:test unit + API tests
```

### Path to production
1. Replace each mock in `integrations.js` with a real adapter: open-banking AISP, tax-authority API, credit bureau, e-invoicing, card acquirer.
2. Add bank connectors for core banking, LOS and disbursement, using webhooks or an ESB.
3. Move to PostgreSQL. Add SSO/OIDC for bank users, MFA, field-level encryption and in-country hosting.
4. Calibrate the scorecard on pilot performance data, then move to a statistical (v2) model with monitoring.
5. Add KYB/AML screening, document upload/OCR, e-signature, and Shari'a board sign-off on Islamic structures.
