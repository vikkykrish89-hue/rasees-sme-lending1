/* Raseed SME Lending – single-page frontend (no build step). */
'use strict';

// ============================================================ utilities
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Minimal, safe markdown for AI text: escapes first, then ## headings, bullets, **bold**. */
function mdToHtml(src) {
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  let out = '', list = false;
  for (const raw of String(src || '').split('\n')) {
    const line = raw.trim();
    const li = line.match(/^[-*] (.*)$/);
    if (li) { if (!list) { out += '<ul class="md">'; list = true; } out += `<li>${inline(li[1])}</li>`; continue; }
    if (list) { out += '</ul>'; list = false; }
    const h = line.match(/^#{1,4} (.*)$/);
    if (h) out += `<h4 class="md-h">${inline(h[1])}</h4>`;
    else if (line) out += `<p>${inline(line)}</p>`;
  }
  return out + (list ? '</ul>' : '');
}
const omr = (x, d = 0) => (x === null || x === undefined || Number.isNaN(x)) ? '—' : 'OMR ' + Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const compact = (x) => { x = Number(x) || 0; return x >= 1e6 ? (x / 1e6).toFixed(2) + 'M' : x >= 1e3 ? (x / 1e3).toFixed(x >= 1e5 ? 0 : 1) + 'k' : String(Math.round(x)); };
const pct = (x, d = 0) => (x === null || x === undefined) ? '—' : (x * 100).toFixed(d) + '%';
const date = (s) => s ? String(s).slice(0, 10) : '—';
const dt = (s) => s ? String(s).slice(0, 16).replace('T', ' ') : '—';
const initials = (n) => String(n || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const qs = () => Object.fromEntries(new URLSearchParams((location.hash.split('?')[1]) || ''));

const state = { token: null, me: null, meta: null };
try { state.token = localStorage.getItem('raseed.token'); } catch { /* storage unavailable */ }

async function api(method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  const res = await fetch('/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (res.status === 401 && state.token && path !== '/auth/login') { logout(); throw new Error('Session expired – please sign in again'); }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}
const GET = (p) => api('GET', p);
const POST = (p, b) => api('POST', p, b || {});
const PUT = (p, b) => api('PUT', p, b || {});

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = 'toast'), 3200);
}

function modal({ title, body, submitLabel = 'Confirm', danger = false, onSubmit, wide = false }) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-bg"><div class="modal" style="${wide ? 'max-width:760px' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <header><h2 style="margin:0">${esc(title)}</h2><button class="x" data-close aria-label="Close">×</button></header>
    <form><div class="body">${body}</div>
    <footer><button type="button" class="btn ghost" data-close>Cancel</button>${onSubmit ? `<button class="btn ${danger ? 'danger' : 'accent'}" type="submit">${esc(submitLabel)}</button>` : ''}</footer></form></div></div>`;
  const close = () => (root.innerHTML = '');
  $$('[data-close]', root).forEach((b) => b.addEventListener('click', close));
  $('.modal-bg', root).addEventListener('click', (e) => { if (e.target.classList.contains('modal-bg')) close(); });
  const form = $('form', root);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!onSubmit) return close();
    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    try { await onSubmit(new FormData(form), form); close(); }
    catch (err) { toast(err.message, true); btn.disabled = false; }
  });
  const first = $('input,select,textarea', form);
  if (first) first.focus();
  return form;
}

// ============================================================ UI atoms
const STATUS = {
  DRAFT: ['Draft', ''], UNDER_REVIEW: ['Under review', 'b-blue'], INFO_REQUESTED: ['Info requested', 'b-amber'],
  APPROVED: ['Offer issued', 'b-green'], OFFER_ACCEPTED: ['Offer accepted', 'b-green'], DISBURSED: ['Disbursed', 'b-dark'],
  DECLINED: ['Declined', 'b-red'], WITHDRAWN: ['Withdrawn', ''], CLOSED: ['Closed', ''],
  ACTIVE: ['Active', 'b-green'], OVERDUE: ['Overdue', 'b-red'],
  CONNECTED: ['Connected', 'b-green'], NOT_CONNECTED: ['Not connected', ''],
  OPEN: ['Open', ''], CONFIRMED: ['Buyer-confirmed', 'b-green'], IN_FINANCING: ['In financing', 'b-blue'], FINANCED: ['Financed', 'b-dark'], PAID: ['Paid', ''],
  PENDING: ['Locked – pending', 'b-amber'], RELEASED: ['Released', ''], SETTLED: ['Settled', ''],
  APPROVE: ['Approve', 'b-green'], REFER: ['Refer', 'b-amber'], DECLINE: ['Decline', 'b-red'],
};
const badge = (s) => { const [l, c] = STATUS[s] || [s, '']; return `<span class="badge ${c}">${esc(l)}</span>`; };
const gradeChip = (g, lg = false) => g ? `<span class="grade g${esc(g)} ${lg ? 'lg' : ''}" title="Risk grade ${esc(g)}">${esc(g)}</span>` : '<span class="muted">—</span>';
const bankPill = (name, color) => `<span class="bank-pill"><i style="background:${esc(color || '#999')}"></i>${esc(name)}</span>`;
const kpi = (label, value, sub = '') => `<div class="card kpi"><div class="label">${esc(label)}</div><div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
const empty = (msg) => `<div class="empty">${esc(msg)}</div>`;
const scoreColor = (s) => s >= 80 ? 'var(--gA)' : s >= 70 ? 'var(--gB)' : s >= 60 ? 'var(--gC)' : s >= 50 ? 'var(--gD)' : 'var(--gE)';

function gauge(score, grade) {
  const s = Math.max(0, Math.min(100, score || 0));
  const a = Math.PI * (1 - s / 100);
  const x = 100 + 80 * Math.cos(a), y = 100 - 80 * Math.sin(a);
  return `<svg viewBox="0 0 200 120" width="200" role="img" aria-label="Score ${s} of 100">
    <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="#edf1f3" stroke-width="16" stroke-linecap="round"/>
    <path d="M20 100 A80 80 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}" fill="none" stroke="${scoreColor(s)}" stroke-width="16" stroke-linecap="round"/>
    <text x="100" y="92" text-anchor="middle" font-size="32" font-weight="800" fill="#0e1c24">${s.toFixed(0)}</text>
    <text x="100" y="112" text-anchor="middle" font-size="11" fill="#6b7c86">score / 100 · grade ${esc(grade || '')}</text></svg>`;
}

/** Grouped bar chart. series: [{name,color,values}] */
function barChart(labels, series, { height = 200, fmt = compact } = {}) {
  const W = 640, H = height, pl = 46, pb = 26, pt = 10;
  const max = Math.max(1, ...series.flatMap((s) => s.values)) * 1.1;
  const cw = (W - pl - 8) / labels.length;
  const bw = Math.min(26, (cw - 6) / series.length);
  let g = '';
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i, y = H - pb - ((H - pb - pt) * i) / 4;
    g += `<line x1="${pl}" x2="${W}" y1="${y}" y2="${y}" stroke="#edf1f3"/><text x="${pl - 6}" y="${y + 4}" font-size="10" text-anchor="end" fill="#6b7c86">${fmt(v)}</text>`;
  }
  labels.forEach((lab, i) => {
    const x0 = pl + i * cw + (cw - bw * series.length) / 2;
    series.forEach((s, k) => {
      const v = s.values[i] || 0, h = ((H - pb - pt) * v) / max;
      g += `<rect x="${x0 + k * bw}" y="${H - pb - h}" width="${bw - 2}" height="${h}" rx="2" fill="${s.color}"><title>${esc(s.name)} ${esc(lab)}: ${fmt(v)}</title></rect>`;
    });
    g += `<text x="${pl + i * cw + cw / 2}" y="${H - 8}" font-size="10" text-anchor="middle" fill="#6b7c86">${esc(lab)}</text>`;
  });
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${g}</svg>
    <div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div></div>`;
}

function hbars(entries, { fmt = (v) => v, color = 'var(--brand-2)' } = {}) {
  const max = Math.max(1, ...entries.map(([, v]) => v));
  return entries.map(([k, v, c]) => `<div class="hbar-row"><span>${esc(k)}</span><div class="bar"><i style="width:${(v / max) * 100}%;background:${c || color}"></i></div><span class="num">${fmt(v)}</span></div>`).join('') || empty('No data');
}

function table(cols, rows, { onClick, emptyMsg = 'Nothing here yet' } = {}) {
  if (!rows.length) return empty(emptyMsg);
  return `<div class="table-wrap"><table class="t"><thead><tr>${cols.map((c) => `<th class="${c.num ? 'num' : ''}">${esc(c.h)}</th>`).join('')}</tr></thead>
  <tbody>${rows.map((r, i) => `<tr ${onClick ? `class="click" data-row="${i}"` : ''}>${cols.map((c) => `<td class="${c.num ? 'num' : ''}">${c.v(r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function bindRows(el, rows, fn) { $$('tr[data-row]', el).forEach((tr) => tr.addEventListener('click', () => fn(rows[Number(tr.dataset.row)]))); }

// ============================================================ auth & shell
function logout() {
  state.token = null; state.me = null; state.copilot = null;
  try { localStorage.removeItem('raseed.token'); } catch { /* ignore */ }
  location.hash = '#/login';
}
async function setSession(token) {
  state.token = token;
  try { localStorage.setItem('raseed.token', token); } catch { /* ignore */ }
  state.me = await GET('/me');
}

const NAV = {
  SME: [['#/sme', 'Overview', '◧'], ['#/sme/marketplace', 'Financing offers', '◎'], ['#/sme/applications', 'My applications', '☰'], ['#/sme/invoices', 'Invoices', '▤'], ['#/sme/data', 'Data connections', '⇄'], ['#/sme/facilities', 'My facilities', '◫']],
  BANK_OFFICER: [['#/bank', 'Portfolio dashboard', '◧'], ['#/bank/pipeline', 'Credit pipeline', '☰'], ['#/bank/facilities', 'Facilities', '◫'], ['#/bank/programs', 'Supply-chain programmes', '⛓']],
  BANK_ADMIN: [['#/bank', 'Portfolio dashboard', '◧'], ['#/bank/pipeline', 'Credit pipeline', '☰'], ['#/bank/facilities', 'Facilities', '◫'], ['#/bank/programs', 'Supply-chain programmes', '⛓'], ['#/bank/config', 'Products & policy', '⚙']],
  ANCHOR: [['#/anchor', 'Programme overview', '◧'], ['#/anchor/invoices', 'Supplier invoices', '▤'], ['#/anchor/erp', 'ERP sync (SAP / CSV)', '⇄']],
  PLATFORM_ADMIN: [['#/admin', 'Platform overview', '◧'], ['#/admin/pipeline', 'All applications', '☰'], ['#/admin/registry', 'Invoice registry', '▤'], ['#/admin/leads', 'Sales leads', '☏'], ['#/admin/audit', 'Audit log', '⌕']],
};
const ROLE_LABEL = { SME: 'SME customer', BANK_OFFICER: 'Credit officer', BANK_ADMIN: 'Bank administrator', ANCHOR: 'Anchor corporate', PLATFORM_ADMIN: 'Platform admin' };
const HOME = { SME: '#/sme', BANK_OFFICER: '#/bank', BANK_ADMIN: '#/bank', ANCHOR: '#/anchor', PLATFORM_ADMIN: '#/admin' };

const LOGO = `<svg width="30" height="30" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#135e7a"/><path d="M8 22 L14 14 L18 18 L24 9" stroke="#33d1a7" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function shell(contentHtml) {
  const { user, company, bank } = state.me;
  const nav = NAV[user.role] || [];
  const cur = location.hash.split('?')[0].replace(/^#\/(bank|admin)\/applications\/.*/, (m, r) => `#/${r}/pipeline`).replace(/^#\/sme\/apply$/, '#/sme/marketplace');
  const active = nav.map(([h]) => h).filter((h) => cur === h || cur.startsWith(h + '/')).sort((a, b) => b.length - a.length)[0];
  const org = bank ? bankPill(bank.name, bank.color) : company ? esc(company.name) : 'Raseed Platform';
  $('#app').innerHTML = `<div class="shell">
    <aside class="sidebar"><div class="logo">${LOGO}<div>Raseed<small>SME LENDING PLATFORM</small></div></div>
      <div class="nav"><div class="sec">${esc(ROLE_LABEL[user.role])}</div>
      ${nav.map(([h, l, i]) => `<a href="${h}" class="${h === active ? 'active' : ''}"><span aria-hidden="true">${i}</span>${esc(l)}</a>`).join('')}</div>
      <div class="foot">Model: ${esc(state.meta ? state.meta.modelVersion : '')}<br>Sandbox data – not for production use</div></aside>
    <div class="main"><div class="topbar"><div class="row"><button class="btn ghost sm menu-btn" id="menu" aria-label="Menu">☰</button><div>${org}</div></div>
      <div class="who"><div class="meta" style="text-align:right"><div style="font-weight:600">${esc(user.name)}</div><small>${esc(user.email)}</small></div>
      <div class="avatar">${esc(initials(user.name))}</div><button class="btn ghost sm" id="logout">Sign out</button></div></div>
      <div class="content" id="view">${contentHtml}</div></div></div>`;
  if (user.role === 'SME') mountCopilot();
  $('#logout').onclick = logout;
  $('#menu').onclick = () => $('.shell').classList.toggle('nav-open');
  $$('.nav a').forEach((a) => a.addEventListener('click', () => $('.shell').classList.remove('nav-open')));
  return $('#view');
}

// ============================================================ chat widget (SME Copilot, Sales agent)
function chatWidget({ key, host, fab, title, subtitle, intro, suggestions, endpoint, afterReply }) {
  state[key] = state[key] || { open: false, history: [], busy: false };
  const c = state[key];
  const root = document.createElement('div');
  host.appendChild(root);
  const draw = () => {
    root.innerHTML = c.open ? `<section class="cp-panel" role="dialog" aria-label="${esc(title)}">
      <header><div><b>${esc(title)}</b> <span class="ai-tag">AI</span><br><small>${esc(subtitle)}</small></div><button class="x" data-close aria-label="Close">×</button></header>
      <div class="cp-log">${c.history.length ? c.history.map((m) => `<div class="cp-msg ${m.role}">${m.role === 'assistant' ? mdToHtml(m.content) : esc(m.content)}</div>`).join('') : `<p class="muted">${esc(intro)}</p><div class="cp-sugg">${suggestions.map((q) => `<button type="button" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>`}
      ${c.busy ? '<div class="cp-msg assistant"><span class="dots">Thinking</span></div>' : ''}<div class="cp-extra"></div></div>
      <form><input maxlength="1000" placeholder="Type a message…" autocomplete="off" aria-label="Message" ${c.busy ? 'disabled' : ''}><button class="btn sm accent" ${c.busy ? 'disabled' : ''}>Send</button></form></section>`
      : `<button class="cp-fab"><span class="ai-tag">AI</span> ${esc(fab)}</button>`;
    const log = $('.cp-log', root); if (log) log.scrollTop = log.scrollHeight;
    const fabBtn = $('.cp-fab', root); if (fabBtn) fabBtn.onclick = () => { c.open = true; draw(); };
    const close = $('[data-close]', root); if (close) close.onclick = () => { c.open = false; draw(); };
    $$('[data-q]', root).forEach((b) => (b.onclick = () => ask(b.dataset.q)));
    const form = $('form', root);
    if (form) { form.onsubmit = (e) => { e.preventDefault(); const q = $('input', form).value.trim(); if (q) ask(q); }; if (!c.busy) $('input', form).focus(); }
    if (c.open && afterReply) afterReply(c, $('.cp-extra', root));
  };
  const ask = async (q) => {
    if (c.busy) return;
    c.history.push({ role: 'user', content: q }); c.busy = true; draw();
    try {
      const r = await POST(endpoint, { messages: c.history });
      c.history.push({ role: 'assistant', content: r.reply });
      c.lastGeneratedBy = r.generatedBy;
    } catch (e) { c.history.push({ role: 'assistant', content: `Sorry – ${e.message}` }); }
    c.busy = false; draw();
  };
  draw();
}

function mountCopilot() {
  chatWidget({
    key: 'copilot', host: $('.shell'), fab: 'Ask Copilot', title: 'Raseed Copilot', subtitle: 'Answers from your own data. Indicative only; banks decide.',
    intro: 'Ask about your offers, applications, invoices or how to improve your grade. You can write in English or Arabic.',
    suggestions: ['What is the most I can borrow right now?', 'Why is my limit lower than I asked for?', 'What should I do to improve my grade?', 'Which of my invoices can I finance?'],
    endpoint: '/sme/copilot',
  });
}

/** Sales agent on the public login page, with a booking form when AI is offline. */
function mountSales() {
  chatWidget({
    key: 'sales', host: $('#app'), fab: 'Talk to sales', title: 'Raseed sales', subtitle: 'Ask about Raseed or book a meeting with our team.',
    intro: 'Hello! I can explain how Raseed works for anchor companies, suppliers and banks, and book a 30-minute meeting with our team.',
    suggestions: ['How does supplier finance work for my suppliers?', 'We are a bank – how do we integrate?', 'Book a demo meeting'],
    endpoint: '/sales/chat',
    afterReply: (c, box) => {
      if (c.lastGeneratedBy !== 'none' || c.busy) return;
      box.innerHTML = '<div class="spinner"></div>';
      GET('/sales/slots').then((slots) => {
        box.innerHTML = `<form class="cp-book"><b>Book a meeting</b>
          <input name="name" placeholder="Your name" required><input name="company" placeholder="Company" required>
          <select name="segment"><option value="ANCHOR">Anchor corporate</option><option value="SUPPLIER">Supplier / distributor</option><option value="BANK">Bank</option><option value="SME">SME</option><option value="OTHER">Other</option></select>
          <input name="email" type="email" placeholder="Work email" required>
          <select name="slot">${slots.map((x) => `<option value="${esc(x.slot)}">${esc(x.label)}</option>`).join('')}</select>
          <button class="btn sm accent">Book</button></form>`;
        $('form', box).onsubmit = async (e) => {
          e.preventDefault();
          try { const r = await POST('/sales/book', Object.fromEntries(new FormData(e.target))); c.history.push({ role: 'assistant', content: `Booked: **${r.label}**. Our team will send an invitation to your email.` }); c.lastGeneratedBy = 'booked'; box.innerHTML = ''; toast('Meeting booked'); $('.cp-log').insertAdjacentHTML('beforeend', `<div class="cp-msg assistant"><p>Booked: <b>${esc(r.label)}</b>. Our team will send an invitation to your email.</p></div>`); }
          catch (err) { toast(err.message, true); }
        };
      }).catch(() => { box.innerHTML = ''; });
    },
  });
}

// ============================================================ login / register
const DEMO = [
  ['SME', 'khalid@alwadi.om', 'Al Wadi Trading – strong profile'],
  ['SME', 'aisha@soharprecision.om', 'Sohar Precision – Majan supplier'],
  ['SME', 'maryam@dhofarfresh.om', 'Dhofar Fresh Foods – young F&B'],
  ['Bank', 'officer@gulfhorizon.bank', 'Gulf Horizon Bank – credit officer'],
  ['Bank', 'admin@gulfhorizon.bank', 'Gulf Horizon Bank – admin'],
  ['Bank', 'officer@alsahel.bank', 'Al Sahel Islamic Bank – officer'],
  ['Anchor', 'treasury@majanpetro.om', 'Majan Petrochemicals – anchor'],
  ['Platform', 'admin@raseed.io', 'Platform administrator'],
];

function authLayout(formHtml) {
  $('#app').innerHTML = `<div class="auth">
    <section class="auth-hero"><div class="logo" style="padding:0">${LOGO}<div>Raseed<small>SME LENDING PLATFORM</small></div></div>
      <h1>SME credit decisions in minutes, not weeks.</h1>
      <p>A white-label origination and risk-scoring layer that plugs into partner banks, covering receivables, VAT-based lines, supply-chain finance and term lending.</p>
      <ul>
        <li><span class="tick">✓</span><div><b>One application, many lenders.</b> SMEs see pre-qualified offers from every partner bank.</div></li>
        <li><span class="tick">✓</span><div><b>Alternative-data scoring.</b> Bank statements, VAT filings, bureau and trade data become an explainable grade, limit and price.</div></li>
        <li><span class="tick">✓</span><div><b>Banks stay in control.</b> Configurable products, policy rules and approval mandates for each institution.</div></li>
        <li><span class="tick">✓</span><div><b>Supply-chain ready.</b> Anchor programmes and an invoice registry that blocks double financing.</div></li>
        <li><span class="tick">✓</span><div><b>Islamic & conventional.</b> Murabaha, Wakala, Ijara and Musharaka structures on the same rails.</div></li>
      </ul></section>
    <section class="auth-form">${formHtml}</section></div>`;
}

function viewLogin() {
  authLayout(`<div class="card"><h1>Sign in</h1><p class="muted">Use a demo account below (password <code>demo1234</code>) or register a new SME.</p>
    <form id="login"><label class="f"><span>Email</span><input name="email" type="email" required autocomplete="username"></label>
    <label class="f"><span>Password</span><input name="password" type="password" required autocomplete="current-password"></label>
    <button class="btn block" type="submit">Sign in</button></form>
    <p style="margin-top:12px" class="muted">New SME? <a href="#/register">Create a business account →</a></p>
    <h4 style="margin-top:18px">Demo accounts</h4>
    <div class="demo-users">${DEMO.map(([r, e, d]) => `<button type="button" data-email="${e}"><span><b>${esc(d)}</b><br><small>${esc(e)}</small></span><span class="badge">${r}</span></button>`).join('')}</div></div>`);
  const form = $('#login');
  const go = async (email, password) => {
    try {
      const r = await POST('/auth/login', { email, password });
      await setSession(r.token);
      location.hash = HOME[r.user.role];
    } catch (e) { toast(e.message, true); }
  };
  form.onsubmit = (e) => { e.preventDefault(); const f = new FormData(form); go(f.get('email'), f.get('password')); };
  $$('.demo-users button').forEach((b) => (b.onclick = () => go(b.dataset.email, 'demo1234')));
  mountSales();
}

function viewRegister() {
  const sectors = state.meta.sectors;
  authLayout(`<div class="card"><h1>Register your business</h1><p class="muted">We verify your Commercial Registration (CR) and set up your financing profile.</p>
    <form id="reg">
      <label class="f"><span>Company name</span><input name="companyName" required maxlength="120"></label>
      <div class="grid g2"><label class="f"><span>CR number (7 digits)</span><input name="crNumber" required pattern="\\d{7}" inputmode="numeric"></label>
      <label class="f"><span>Year established</span><input name="establishedYear" type="number" min="1950" max="${new Date().getFullYear()}" required></label></div>
      <div class="grid g2"><label class="f"><span>Sector</span><select name="sector">${sectors.map((s) => `<option>${esc(s)}</option>`).join('')}</select></label>
      <label class="f"><span>Employees</span><input name="employees" type="number" min="1" value="10"></label></div>
      <div class="grid g2"><label class="f"><span>City</span><input name="city" value="Muscat"></label>
      <label class="f"><span>SME authority (Riyada) card</span><select name="riyadaCard"><option value="1">Yes</option><option value="">No</option></select></label></div>
      <hr style="border:none;border-top:1px solid var(--line);margin:6px 0 14px">
      <label class="f"><span>Your full name</span><input name="name" required></label>
      <div class="grid g2"><label class="f"><span>Email</span><input name="email" type="email" required></label>
      <label class="f"><span>Password (min 8)</span><input name="password" type="password" minlength="8" required></label></div>
      <button class="btn block accent" type="submit">Create account</button></form>
    <p style="margin-top:12px" class="muted">Already registered? <a href="#/login">Sign in</a></p></div>`);
  $('#reg').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    try {
      const r = await POST('/auth/register', body);
      await setSession(r.token);
      toast('Welcome to Raseed! Connect your data to see offers.');
      location.hash = '#/sme/data';
    } catch (err) { toast(err.message, true); }
  };
}

// ============================================================ SME views
async function viewSmeHome() {
  const [apps, sources, facs, elig] = await Promise.all([GET('/applications'), GET('/sme/sources'), GET('/sme/facilities'), GET('/sme/eligibility')]);
  const c = state.me.company;
  const connected = sources.filter((s) => s.status === 'CONNECTED').length;
  const best = elig.filter((e) => e.status === 'ELIGIBLE').sort((a, b) => b.indicativeLimit - a.indicativeLimit);
  const outstanding = facs.filter((f) => f.status !== 'CLOSED').reduce((s, f) => s + f.outstanding, 0);
  const v = shell(`<div class="page-head"><div><h1>Welcome, ${esc(state.me.user.name.split(' ')[0])}</h1><p>${esc(c.name)} · CR ${esc(c.cr_number)} · ${esc(c.sector)} · est. ${c.established_year}</p></div>
    <a class="btn accent" href="#/sme/marketplace">See financing offers</a></div>
    ${connected < 3 ? `<div class="alert amber">Connect at least your bank statements and credit bureau to unlock personalised offers. <a href="#/sme/data">Connect data →</a></div>` : ''}
    <div class="grid g4">
      ${kpi('Data connected', `${connected}/${sources.length}`, 'sources shared with consent')}
      ${kpi('Pre-qualified offers', best.length, best.length ? `up to ${omr(best[0].indicativeLimit)}` : 'connect data to unlock')}
      ${kpi('Active applications', apps.filter((a) => ['UNDER_REVIEW', 'INFO_REQUESTED', 'APPROVED', 'OFFER_ACCEPTED'].includes(a.status)).length)}
      ${kpi('Outstanding', omr(outstanding), `${facs.filter((f) => f.status !== 'CLOSED').length} active facilities`)}
    </div>
    <div class="grid g2" style="margin-top:16px">
      <div class="card"><div class="card-head"><h2>Recent applications</h2><a href="#/sme/applications">All →</a></div><div id="apps"></div></div>
      <div class="card"><div class="card-head"><h2>Top offers for you</h2><a href="#/sme/marketplace">All →</a></div>
      ${best.slice(0, 4).map((e) => `<div class="row between" style="padding:9px 0;border-bottom:1px dashed var(--line)"><div><b>${esc(e.productName)}</b>${e.programName ? ` <small>· ${esc(e.programName)}</small>` : ''}<br>${bankPill(e.bankName, e.bankColor)}</div>
        <div style="text-align:right"><b>${omr(e.indicativeLimit)}</b><br><small>from ${e.rate.toFixed(2)}% · grade ${esc(e.grade)}</small></div></div>`).join('') || empty('No offers yet – connect your data')}
      </div></div>`);
  const rows = apps.slice(0, 6);
  $('#apps', v).innerHTML = table([
    { h: 'Ref', v: (a) => `<b>${esc(a.ref)}</b><br><small>${esc(a.productName)}</small>` },
    { h: 'Bank', v: (a) => esc(a.bank_name) },
    { h: 'Amount', num: true, v: (a) => omr(a.amount) },
    { h: 'Status', v: (a) => badge(a.status) },
  ], rows, { onClick: true, emptyMsg: 'No applications yet' });
  bindRows($('#apps', v), rows, (a) => (location.hash = `#/sme/applications/${a.id}`));
}

async function viewSmeMarketplace() {
  const elig = await GET('/sme/eligibility');
  const v = shell(`<div class="page-head"><div><h1>Financing offers</h1><p>Pre-qualified, indicative offers from all partner banks based on your connected data. A final decision is made by the bank.</p></div></div>
    <div class="tabs" id="cat"></div><div class="grid g3" id="cards"></div>`);
  const cats = ['All', ...new Set(elig.map((e) => e.category))];
  let cur = 'All';
  const draw = () => {
    $('#cat', v).innerHTML = cats.map((c) => `<button class="${c === cur ? 'active' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('');
    $$('#cat button', v).forEach((b) => (b.onclick = () => { cur = b.dataset.c; draw(); }));
    const list = elig.filter((e) => cur === 'All' || e.category === cur).sort((a, b) => ({ ELIGIBLE: 0, NEEDS_INVOICES: 1, NEEDS_CONTRACT: 1, DATA_NEEDED: 2, NOT_ELIGIBLE: 3 }[a.status] - { ELIGIBLE: 0, NEEDS_INVOICES: 1, NEEDS_CONTRACT: 1, DATA_NEEDED: 2, NOT_ELIGIBLE: 3 }[b.status]));
    $('#cards', v).innerHTML = list.map((e) => {
      const p = state.meta.products.find((x) => x.code === e.productCode);
      const link = `#/sme/apply?bank=${e.bankId}&product=${e.productCode}${e.programId ? `&program=${e.programId}` : ''}`;
      let body = '', action = '';
      if (e.status === 'ELIGIBLE') {
        body = `<div class="lim">${omr(e.indicativeLimit)}</div><small>indicative limit · from <b>${e.rate.toFixed(2)}%</b> p.a. · grade ${gradeChip(e.grade)}</small><p class="hint" style="margin-top:8px">${esc(e.basis)}</p>`;
        action = `<a class="btn sm accent" href="${link}">Apply</a>`;
      } else if (e.status === 'DATA_NEEDED') {
        body = `<div class="alert amber" style="margin:10px 0 0">Connect: ${e.missing.map((m) => esc(m.replace('_', ' ').toLowerCase())).join(', ')}</div>`;
        action = `<a class="btn sm ghost" href="#/sme/data">Connect data</a>`;
      } else if (e.status === 'NEEDS_INVOICES') {
        body = `<div class="alert blue" style="margin:10px 0 0">${e.productCode === 'REVERSE_FACTORING' ? 'No anchor-confirmed invoices available yet.' : 'Upload invoices to see your limit.'}</div>`;
        action = `<a class="btn sm ghost" href="#/sme/invoices">Manage invoices</a>`;
      } else if (e.status === 'NEEDS_CONTRACT') {
        body = `<p class="hint" style="margin-top:10px">Limit depends on your contract / LPO value. Up to OMR ${compact(e.maxAmount)}.</p>`;
        action = `<a class="btn sm accent" href="${link}">Apply</a>`;
      } else {
        body = `<div class="alert red" style="margin:10px 0 0">Not eligible at this time${e.blockers && e.blockers.length ? `: ${esc(e.blockers[0])}` : ''}</div>`;
      }
      return `<div class="card product-card"><div class="row between"><span class="tag">${esc(e.category)}</span>${bankPill(e.bankName, e.bankColor)}</div>
        <h3 style="margin-top:8px">${esc(e.productName)}</h3><small>${esc(e.programName || p.tagline)}</small>${body}
        <div class="foot"><small>${e.isIslamic ? 'Shari\'a-compliant · ' + esc(p.islamicStructure) : `${e.minTenor}–${e.maxTenor} months`}</small>${action}</div></div>`;
    }).join('') || empty('No products in this category');
  };
  draw();
}

async function viewSmeApply() {
  const q = qs();
  const [banks, invoices, programs] = await Promise.all([GET('/banks'), GET('/sme/invoices'), GET('/sme/programs')]);
  const v = shell(`<div class="page-head"><div><h1>New financing application</h1><p>Your connected data is shared only with the bank you apply to.</p></div></div>
    <div class="split"><div class="card"><form id="f">
      <div class="grid g2"><label class="f"><span>Bank</span><select name="bankId">${banks.map((b) => `<option value="${b.id}" ${b.id === q.bank ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
      <label class="f"><span>Product</span><select name="productCode"></select></label></div>
      <div id="dyn"></div>
      <div class="grid g2"><label class="f"><span>Amount (OMR)</span><input name="amount" type="number" min="1" step="100" required></label>
      <label class="f"><span>Tenor (months)</span><input name="tenorMonths" type="number" min="1" required></label></div>
      <label class="f"><span>Structure</span><select name="structure"></select></label>
      <label class="f"><span>Purpose of financing</span><textarea name="purpose" maxlength="500" placeholder="e.g. Purchase of raw materials for confirmed orders"></textarea></label>
      <label class="check"><input type="checkbox" name="consent" required><span>I confirm the information is accurate and consent to sharing my connected data (bank statements, tax, bureau and trade data) with the selected bank for credit assessment.</span></label>
      <div class="row" style="margin-top:10px"><button class="btn accent" type="submit">Submit application</button><a class="btn ghost" href="#/sme/marketplace">Cancel</a></div>
    </form></div>
    <div class="stack"><div class="quote" id="quote"><small>Live indicative quote</small><div class="big">—</div></div><div class="card" id="pinfo"></div></div></div>`);
  const f = $('#f', v);
  const bankSel = f.bankId, prodSel = f.productCode;
  const bank = () => banks.find((b) => b.id === bankSel.value);
  const product = () => state.meta.products.find((p) => p.code === prodSel.value);
  const fillProducts = (pref) => {
    prodSel.innerHTML = bank().products.map((p) => `<option value="${p.code}" ${p.code === pref ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  };
  const dyn = () => {
    const p = product(), b = bank(), bp = b.products.find((x) => x.code === p.code);
    f.structure.innerHTML = b.isIslamic ? `<option value="ISLAMIC">Islamic – ${esc(p.islamicStructure)}</option>`
      : `<option value="CONVENTIONAL">Conventional</option><option value="ISLAMIC">Islamic window – ${esc(p.islamicStructure)}</option>`;
    f.tenorMonths.min = bp.minTenor; f.tenorMonths.max = bp.maxTenor;
    if (!f.tenorMonths.value || f.tenorMonths.value < bp.minTenor || f.tenorMonths.value > bp.maxTenor) f.tenorMonths.value = bp.minTenor;
    f.amount.min = bp.minAmount; f.amount.max = bp.maxAmount;
    let h = '';
    if (p.requiresProgram) {
      const ps = programs.filter((x) => x.bank_id === b.id && x.type === p.code);
      h += `<label class="f"><span>Supply-chain programme</span><select name="programId">${ps.map((x) => `<option value="${x.id}" ${String(x.id) === q.program ? 'selected' : ''}>${esc(x.name)}</option>`).join('') || '<option value="">You are not onboarded to a programme at this bank</option>'}</select></label>`;
    }
    if (p.requiresInvoices) {
      const ps = programs.filter((x) => x.bank_id === b.id && x.type === p.code);
      const list = invoices.filter((i) => ['OPEN', 'CONFIRMED'].includes(i.status) && (p.code !== 'REVERSE_FACTORING' || (i.confirmed_by_buyer && ps.some((x) => x.anchor_company_id === i.buyer_company_id))));
      h += `<div class="f"><span style="display:block;font-size:12.5px;font-weight:600;color:var(--ink-2);margin-bottom:5px">Invoices to finance</span>${list.map((i) => `<label class="check"><input type="checkbox" name="inv" value="${i.id}"><span><b>${esc(i.invoice_no)}</b> · ${esc(i.buyer_name)} ${i.confirmed_by_buyer ? badge('CONFIRMED') : ''}<br><small>${omr(i.amount)} · due ${esc(i.due_date)} · buyer rating ${esc(i.buyer_rating)}</small></span></label>`).join('') || `<div class="alert amber">No eligible invoices. <a href="#/sme/invoices">Add invoices →</a></div>`}</div>`;
    }
    if (p.requiresContract) h += `<label class="f"><span>Contract / LPO value (OMR) <button type="button" class="btn sm ghost" id="readlpo" style="margin-left:6px"><span class="ai-tag">AI</span> Read LPO</button></span><input name="contractValue" type="number" min="1" required></label>`;
    $('#dyn', v).innerHTML = h;
    $$('#dyn input, #dyn select', v).forEach((el) => el.addEventListener('change', () => { if (el.name === 'inv') syncInvoiceAmount(); quote(); }));
    const rl = $('#readlpo', v);
    if (rl) rl.onclick = async () => {
      try {
        const r = await pickAndRead('LPO_OR_CONTRACT');
        const val = r.fields.contractValue ?? r.fields.totalAmount;
        if (val) { f.contractValue.value = val; if (!f.purpose.value) f.purpose.value = `LPO ${r.fields.documentNumber || ''} from ${r.fields.issuerName || 'buyer'}`.trim(); quote(); }
        toast(val ? `Read LPO: ${omr(val)}${r.warnings.length ? ' – ' + r.warnings[0] : ''}` : 'No contract value found – enter it manually', !val);
      } catch (e) { toast(e.message, true); }
    };
    $('#pinfo', v).innerHTML = `<h3>${esc(p.name)}</h3><p class="muted">${esc(p.description)}</p><dl class="dl">
      <dt>Amount</dt><dd>${omr(bp.minAmount)} – ${omr(bp.maxAmount)}</dd><dt>Tenor</dt><dd>${bp.minTenor}–${bp.maxTenor} months</dd>
      <dt>Processing fee</dt><dd>${bp.processingFeePct}%</dd><dt>Data required</dt><dd>${p.requiredData.map((d) => esc(d.replace('_', ' ').toLowerCase())).join(', ')}</dd></dl>`;
  };
  const selectedInvoices = () => $$('input[name=inv]:checked', f).map((i) => Number(i.value));
  const syncInvoiceAmount = () => {
    const tot = selectedInvoices().reduce((s, id) => s + invoices.find((i) => i.id === id).amount, 0);
    if (tot) f.amount.value = Math.floor(tot * (product().code === 'REVERSE_FACTORING' ? 0.95 : 0.85) / 100) * 100;
  };
  const body = () => ({
    bankId: bankSel.value, productCode: prodSel.value, amount: Number(f.amount.value) || null, tenorMonths: Number(f.tenorMonths.value),
    structure: f.structure.value, purpose: f.purpose.value, invoiceIds: selectedInvoices(),
    programId: f.programId ? f.programId.value : null, contractValue: f.contractValue ? Number(f.contractValue.value) || null : null,
  });
  const quote = debounce(async () => {
    try {
      const r = await POST('/sme/quote', body());
      $('#quote', v).innerHTML = `<small>Live indicative quote</small>
        <div class="row between" style="margin-top:6px"><div><div class="big">${omr(r.indicativeLimit)}</div><small>maximum indicative limit</small></div>${gradeChip(r.grade, true)}</div>
        <dl class="dl" style="margin-top:12px"><dt class="muted">${esc(r.rateLabel)}</dt><dd>${r.rate.toFixed(2)}%</dd>
        ${r.instalment ? `<dt class="muted">Est. monthly payment</dt><dd>${omr(r.instalment, 0)}</dd>` : ''}
        <dt class="muted">Indication</dt><dd>${r.recommendation === 'APPROVE' ? 'Likely approval' : r.recommendation === 'REFER' ? 'Manual review' : 'Unlikely as requested'}</dd></dl>
        <small style="display:block;margin-top:10px">${esc(r.basis)}</small>`;
    } catch (e) { $('#quote', v).innerHTML = `<small>Live indicative quote</small><p style="margin-top:8px">${esc(e.message)}</p>`; }
  }, 250);
  bankSel.onchange = () => { fillProducts(prodSel.value); dyn(); quote(); };
  prodSel.onchange = () => { dyn(); quote(); };
  [f.amount, f.tenorMonths, f.structure].forEach((el) => el.addEventListener('input', quote));
  fillProducts(q.product); dyn(); quote();
  f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const app = await POST('/applications', { ...body(), submit: true });
      toast(app.status === 'APPROVED' ? 'Approved instantly! Review your offer.' : 'Application submitted to the bank');
      location.hash = `#/sme/applications/${app.id}`;
    } catch (err) { toast(err.message, true); }
  };
}

async function viewSmeApplications() {
  const apps = await GET('/applications');
  const v = shell(`<div class="page-head"><div><h1>My applications</h1></div><a class="btn accent" href="#/sme/marketplace">New application</a></div><div class="card" id="t"></div>`);
  $('#t', v).innerHTML = table([
    { h: 'Reference', v: (a) => `<b>${esc(a.ref)}</b>` },
    { h: 'Product', v: (a) => esc(a.productName) },
    { h: 'Bank', v: (a) => esc(a.bank_name) },
    { h: 'Amount', num: true, v: (a) => omr(a.amount) },
    { h: 'Tenor', num: true, v: (a) => `${a.tenor_months}m` },
    { h: 'Grade', v: (a) => gradeChip(a.grade) },
    { h: 'Status', v: (a) => badge(a.status) },
    { h: 'Updated', v: (a) => date(a.updated_at) },
  ], apps, { onClick: true, emptyMsg: 'No applications yet' });
  bindRows(v, apps, (a) => (location.hash = `#/sme/applications/${a.id}`));
}

function progressSteps(status) {
  const steps = ['Submitted', 'Credit review', 'Offer', 'Accepted', 'Disbursed'];
  const idx = { DRAFT: -1, UNDER_REVIEW: 1, INFO_REQUESTED: 1, APPROVED: 2, OFFER_ACCEPTED: 3, DISBURSED: 4, CLOSED: 4, DECLINED: 1, WITHDRAWN: 0 }[status] ?? 0;
  const fail = ['DECLINED', 'WITHDRAWN'].includes(status);
  return `<div class="steps">${steps.map((s, i) => `<div class="${i <= idx ? 'done' : ''} ${fail && i === idx ? 'fail' : ''}">${esc(fail && i === idx ? (status === 'DECLINED' ? 'Declined' : 'Withdrawn') : s)}</div>`).join('')}</div>`;
}

function offerCard(app) {
  const o = app.offer;
  if (!o) return '';
  return `<div class="card"><div class="card-head"><h2>Offer</h2><button class="btn ghost sm" id="letter">Offer letter ⇱</button></div>
    <dl class="dl"><dt>Amount</dt><dd>${omr(o.amount)}</dd><dt>Tenor</dt><dd>${o.tenorMonths} months</dd>
    <dt>${esc(o.rateLabel)}</dt><dd>${o.rate.toFixed(2)}%</dd>${o.islamicStructure ? `<dt>Structure</dt><dd>${esc(o.islamicStructure)}</dd>` : ''}
    ${o.instalment ? `<dt>Monthly payment</dt><dd>${omr(o.instalment, 3)}</dd>` : ''}<dt>Total repayable</dt><dd>${omr(o.totalRepayable, 3)}</dd>
    <dt>Processing fee</dt><dd>${omr(o.processingFee, 3)}</dd><dt>Valid until</dt><dd>${esc(o.validUntil)}</dd></dl>
    <h4 style="margin-top:14px">Conditions</h4><ul style="margin:0;padding-left:18px">${o.conditions.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>`;
}
async function openOfferLetter(id) {
  const w = window.open('', '_blank');
  try {
    const html = await GET(`/applications/${id}/offer-letter`);
    if (w) { w.document.open(); w.document.write(html); w.document.close(); }
  } catch (e) { if (w) w.close(); toast(e.message, true); }
}

async function viewSmeApplication(id) {
  const a = await GET(`/applications/${id}`);
  const s = a.scoring;
  const v = shell(`<div class="page-head"><div><h1>${esc(a.product.name)}</h1><p>${esc(a.ref)} · ${bankPill(a.bank_name, a.bank_color)} · submitted ${date(a.submitted_at)}</p></div><div>${badge(a.status)}</div></div>
    <div class="card">${progressSteps(a.status)}</div>
    <div class="split" style="margin-top:16px"><div class="stack">
      ${a.status === 'APPROVED' ? `<div class="alert green"><b>Congratulations!</b> ${esc(a.bank_name)} has issued an offer${a.stp ? ' instantly via automated decisioning' : ''}. Review and accept it below.</div>` : ''}
      ${a.status === 'INFO_REQUESTED' ? `<div class="alert amber"><b>The bank needs more information:</b> ${esc(a.decision.comment)}<br><button class="btn sm" id="resubmit" style="margin-top:8px">Resubmit application</button></div>` : ''}
      ${a.status === 'DECLINED' ? `<div class="alert red"><b>Application declined.</b> ${esc(a.decision.comment)}</div>` : ''}
      ${a.status === 'OFFER_ACCEPTED' ? `<div class="alert blue">Offer accepted – the bank is preparing disbursement.</div>` : ''}
      ${a.facility ? `<div class="alert green">Funds disbursed under facility <b>${esc(a.facility.ref)}</b>. <a href="#/sme/facilities">View repayment schedule →</a></div>` : ''}
      ${offerCard(a)}
      <div class="card"><h2>Application details</h2><dl class="dl"><dt>Requested amount</dt><dd>${omr(a.amount)}</dd><dt>Tenor</dt><dd>${a.tenor_months} months</dd>
        <dt>Structure</dt><dd>${a.structure === 'ISLAMIC' ? 'Islamic – ' + esc(a.product.islamicStructure) : 'Conventional'}</dd>
        ${a.program ? `<dt>Programme</dt><dd>${esc(a.program.name)}</dd>` : ''}${a.contract_value ? `<dt>Contract value</dt><dd>${omr(a.contract_value)}</dd>` : ''}
        <dt>Purpose</dt><dd>${esc(a.purpose || '—')}</dd></dl>
        ${a.invoices.length ? `<h4 style="margin-top:14px">Invoices</h4>${table([{ h: 'Invoice', v: (i) => esc(i.invoice_no) }, { h: 'Buyer', v: (i) => esc(i.buyer_name) }, { h: 'Due', v: (i) => esc(i.due_date) }, { h: 'Amount', num: true, v: (i) => omr(i.amount) }], a.invoices)}` : ''}
      </div></div>
    <div class="stack">${s ? `<div class="card" style="text-align:center"><h4>Your credit profile</h4>${gauge(s.score, s.grade)}
      <div style="text-align:left;margin-top:8px">${s.reasons.positive.map((r) => `<div class="reason"><span class="dot" style="background:var(--accent)"></span>${esc(r.message)}</div>`).join('')}
      ${s.reasons.negative.map((r) => `<div class="reason"><span class="dot" style="background:var(--warn)"></span>${esc(r.message)}</div>`).join('')}</div>
      <p class="hint" style="margin-top:10px">Tip: keep VAT filings on time and reduce returned cheques to improve your grade.</p></div>` : ''}
      <div class="card">${a.status === 'APPROVED' ? `<button class="btn accent block" id="accept">Accept offer</button><div style="height:8px"></div>` : ''}
      ${['DRAFT', 'UNDER_REVIEW', 'INFO_REQUESTED', 'APPROVED'].includes(a.status) ? `<button class="btn ghost block" id="withdraw">Withdraw application</button>` : '<span class="muted">No actions available.</span>'}</div></div></div>`);
  const on = (sel, fn) => { const el = $(sel, v); if (el) el.onclick = fn; };
  on('#letter', () => openOfferLetter(a.id));
  on('#accept', () => modal({ title: 'Accept offer', body: `<p>You are accepting <b>${omr(a.offer.amount)}</b> at <b>${a.offer.rate.toFixed(2)}%</b> for ${a.offer.tenorMonths} months from ${esc(a.bank_name)}.</p><label class="check"><input type="checkbox" required><span>I have read the offer letter and accept the terms and conditions.</span></label>`, submitLabel: 'Accept & e-sign', onSubmit: async () => { await POST(`/applications/${a.id}/accept`); toast('Offer accepted'); render(); } }));
  on('#withdraw', () => modal({ title: 'Withdraw application', body: '<p>Are you sure? Any invoices locked for this application will be released.</p>', danger: true, submitLabel: 'Withdraw', onSubmit: async () => { await POST(`/applications/${a.id}/withdraw`); toast('Application withdrawn'); render(); } }));
  on('#resubmit', async () => { try { await POST(`/applications/${a.id}/submit`); toast('Resubmitted'); render(); } catch (e) { toast(e.message, true); } });
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    if (file.size > 8 * 1024 * 1024) return reject(new Error('File is larger than 8 MB'));
    const r = new FileReader();
    r.onload = () => resolve({ mediaType: file.type, dataBase64: String(r.result).split(',')[1] });
    r.onerror = () => reject(new Error('Could not read the file'));
    r.readAsDataURL(file);
  });
}
/** Opens a file picker, sends the document to the AI reader and returns {fields, warnings}. */
function pickAndRead(expected) {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'application/pdf,image/png,image/jpeg,image/webp';
    input.onchange = async () => {
      if (!input.files[0]) return;
      try { toast('Reading document…'); resolve(await POST('/sme/documents/extract', { ...(await readFile(input.files[0])), expected })); }
      catch (e) { reject(e); }
    };
    input.click();
  });
}
const FAWTARA = { CLEARED: ['Fawtara verified', 'b-green'], MISMATCH: ['Fawtara mismatch', 'b-red'], NOT_FOUND: ['No e-invoice', 'b-amber'], INVALID: ['Invalid UUID', 'b-red'] };

async function viewSmeInvoices() {
  const invs = await GET('/sme/invoices');
  const v = shell(`<div class="page-head"><div><h1>Invoices</h1><p>Invoices you can finance. Fawtara-verified and anchor-confirmed invoices get better advance rates.</p></div>
    <div class="row"><button class="btn ghost" id="read"><span class="ai-tag">AI</span> Read an invoice</button><button class="btn accent" id="add">Add invoice</button></div></div>
    <div class="card" id="t"></div>`);
  $('#t', v).innerHTML = table([
    { h: 'Invoice no.', v: (i) => `<b>${esc(i.invoice_no)}</b>` },
    { h: 'Buyer', v: (i) => `${esc(i.buyer_name)}<br><small>rating ${esc(i.buyer_rating)}</small>` },
    { h: 'Due', v: (i) => esc(i.due_date) },
    { h: 'Amount', num: true, v: (i) => omr(i.amount) },
    { h: 'Source', v: (i) => i.source === 'ANCHOR' ? '<span class="badge b-blue">Anchor upload</span>' : '<span class="badge">Self-uploaded</span>' },
    { h: 'E-invoice', v: (i) => i.fawtara_status ? `<span class="badge ${FAWTARA[i.fawtara_status][1]}">${FAWTARA[i.fawtara_status][0]}</span>` : `<button class="btn sm ghost" data-verify="${i.id}">Verify with Fawtara</button>` },
    { h: 'Status', v: (i) => `${badge(i.status)}${i.registry && !i.registry.sameInvoice && ['PENDING', 'FINANCED'].includes(i.registry.status) ? ' <span class="badge b-red">Duplicate in registry</span>' : ''}` },
  ], invs, { emptyMsg: 'No invoices yet' });
  $$('[data-verify]', v).forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try { const r = await POST(`/sme/invoices/${b.dataset.verify}/fawtara`); toast(r.result.message, r.result.status !== 'CLEARED'); render(); }
    catch (e) { toast(e.message, true); b.disabled = false; }
  }));
  const openForm = (f = {}, warnings = []) => modal({
    title: f.documentNumber ? 'Check the invoice details' : 'Add invoice', submitLabel: 'Save invoice',
    body: `${f.documentNumber ? `<div class="alert blue"><span class="ai-tag">AI</span> Read from your document${f.confidence ? ` (confidence: ${esc(f.confidence.toLowerCase())})` : ''}. Check every field before saving.</div>` : ''}
      ${warnings.map((w) => `<div class="alert amber">${esc(w)}</div>`).join('')}
      <label class="f"><span>Buyer name</span><input name="buyerName" required value="${esc(f.counterpartyName || '')}"></label>
      <div class="grid g2"><label class="f"><span>Buyer CR (optional)</span><input name="buyerCr" pattern="\\d{7}" value="${esc(/^\d{7}$/.test(f.counterpartyCr || '') ? f.counterpartyCr : '')}"></label>
      <label class="f"><span>Buyer type</span><select name="buyerRating"><option value="GOV">Government entity</option><option value="A">Large corporate (A)</option><option value="B" selected>Corporate (B)</option><option value="C">SME (C)</option><option value="D">Other (D)</option></select></label></div>
      <div class="grid g2"><label class="f"><span>Invoice number</span><input name="invoiceNo" required value="${esc(f.documentNumber || '')}"></label><label class="f"><span>Amount (OMR)</span><input name="amount" type="number" step="0.001" min="1" required value="${f.totalAmount ?? ''}"></label></div>
      <div class="grid g2"><label class="f"><span>Issue date</span><input name="issueDate" type="date" required value="${esc(f.issueDate || '')}"></label><label class="f"><span>Due date</span><input name="dueDate" type="date" required value="${esc(f.dueDate || '')}"></label></div>
      <label class="f"><span>Fawtara e-invoice UUID (optional)</span><input name="einvoiceUuid" placeholder="8-4-4-4-12 characters, printed by the QR code" value="${esc(f.einvoiceUuid || '')}"></label>
      <p class="hint">Every invoice is fingerprinted in the platform-wide invoice registry to prevent it being financed twice.</p>`,
    onSubmit: async (fd) => { await POST('/sme/invoices', Object.fromEntries(fd)); toast('Invoice added'); render(); },
  });
  $('#add', v).onclick = () => openForm();
  $('#read', v).onclick = async () => {
    try { const r = await pickAndRead('INVOICE'); openForm(r.fields, r.warnings); } catch (e) { toast(e.message, true); }
  };
}

async function viewSmeData() {
  const sources = await GET('/sme/sources');
  const v = shell(`<div class="page-head"><div><h1>Data connections</h1><p>Share verified data with consent. Better data means faster decisions and better pricing.</p></div></div>
    <div class="grid g3" id="cards"></div><div id="detail" style="margin-top:16px"></div>`);
  const ICON = { BANK_STATEMENTS: '🏦', VAT: '🧾', BUREAU: '📊', TRADE: '🔗', POS: '💳' };
  $('#cards', v).innerHTML = sources.map((s) => `<div class="card"><div class="row between"><span style="font-size:22px">${ICON[s.type] || '•'}</span>${badge(s.status)}</div>
    <h3 style="margin-top:8px">${esc(s.label)}</h3><small>${esc(s.provider)}</small>
    ${s.status === 'CONNECTED' ? `<p class="hint">Consent ${esc(s.consentRef)} · fetched ${dt(s.fetchedAt)}</p>` : '<p class="hint">Not yet shared</p>'}
    <div class="row" style="margin-top:10px"><button class="btn sm ${s.status === 'CONNECTED' ? 'ghost' : 'accent'}" data-connect="${s.type}">${s.status === 'CONNECTED' ? 'Refresh' : 'Connect'}</button>
    ${s.status === 'CONNECTED' ? `<button class="btn sm ghost" data-view="${s.type}">View data</button>` : ''}</div></div>`).join('');
  $$('[data-connect]', v).forEach((b) => (b.onclick = () => {
    const s = sources.find((x) => x.type === b.dataset.connect);
    modal({
      title: `Connect ${s.label}`, submitLabel: 'Give consent & connect',
      body: `<p>Raseed will securely retrieve your <b>${esc(s.label.toLowerCase())}</b> from <b>${esc(s.provider)}</b>.</p>
        <ul class="muted" style="padding-left:18px"><li>Used only to assess financing you apply for</li><li>Shared only with banks you submit an application to</li><li>You can revoke consent at any time</li></ul>
        <label class="check"><input type="checkbox" required><span>I consent to Raseed retrieving and processing this data.</span></label>`,
      onSubmit: async () => { await POST(`/sme/sources/${s.type}/connect`, { consent: true }); toast(`${s.label} connected`); render(); },
    });
  }));
  $$('[data-view]', v).forEach((b) => (b.onclick = async () => {
    const d = await GET(`/sme/sources/${b.dataset.view}`);
    $('#detail', v).innerHTML = `<div class="card">${sourceDetail(b.dataset.view, d)}</div>`;
    $('#detail', v).scrollIntoView({ behavior: 'smooth' });
  }));
}

function sourceDetail(type, d) {
  if (!d) return empty('No data');
  if (type === 'BANK_STATEMENTS') {
    return `<h2>Bank statements · ${esc(d.accountMasked)}</h2>${barChart(d.months.map((m) => m.month.slice(2)), [
      { name: 'Inflows', color: '#17b890', values: d.months.map((m) => m.inflow) }, { name: 'Outflows', color: '#135e7a', values: d.months.map((m) => m.outflow) }])}
      ${table([{ h: 'Month', v: (m) => esc(m.month) }, { h: 'Inflow', num: true, v: (m) => omr(m.inflow) }, { h: 'Outflow', num: true, v: (m) => omr(m.outflow) }, { h: 'Min balance', num: true, v: (m) => omr(m.minBalance) }, { h: 'Returned cheques', num: true, v: (m) => m.bounced ? `<span class="badge b-red">${m.bounced}</span>` : '0' }], d.months)}`;
  }
  if (type === 'VAT') {
    return `<h2>VAT returns · ${esc(d.vatin)}</h2>${barChart(d.returns.map((r) => r.period.slice(2)), [{ name: 'Declared turnover', color: '#2a6fdb', values: d.returns.map((r) => r.turnover) }])}
      ${table([{ h: 'Period', v: (r) => esc(r.period) }, { h: 'Turnover', num: true, v: (r) => omr(r.turnover) }, { h: 'Output VAT', num: true, v: (r) => omr(r.outputVat) }, { h: 'Filing', v: (r) => r.filedOnTime ? '<span class="badge b-green">On time</span>' : `<span class="badge b-amber">${r.daysLate} days late</span>` }], d.returns)}`;
  }
  if (type === 'BUREAU') {
    return `<h2>Credit bureau report · ${esc(d.reportId)}</h2><div class="grid g4">${kpi('Bureau score', d.score)}${kpi('Existing exposure', omr(d.existingExposure))}${kpi('Max DPD (12m)', d.maxDpd12m + ' days')}${kpi('Enquiries (6m)', d.enquiries6m)}</div>`;
  }
  if (type === 'TRADE') {
    return `<h2>Trade & buyer data</h2>${table([{ h: 'Buyer', v: (b) => esc(b.name) }, { h: 'Rating', v: (b) => esc(b.rating) }, { h: 'Share of sales', num: true, v: (b) => pct(b.share) }, { h: 'Avg days to pay', num: true, v: (b) => b.avgDaysToPay }], d.buyers)}<p class="hint">Dilution rate ${pct(d.dilutionRate, 1)}</p>`;
  }
  if (type === 'POS') {
    return `<h2>POS card settlements · ${esc(d.merchantId)}</h2>${barChart(d.months.map((m) => m.month.slice(2)), [{ name: 'Card sales', color: '#c98a0c', values: d.months.map((m) => m.cardSales) }])}`;
  }
  return `<pre>${esc(JSON.stringify(d, null, 2))}</pre>`;
}

async function facilitiesView(path, title, sub) {
  const isBank = !!state.me.bank;
  const [facs, lms] = await Promise.all([GET(path), isBank ? GET('/bank/lms') : Promise.resolve(null)]);
  const lr = lms && lms.lastResult;
  const v = shell(`<div class="page-head"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div></div>
    ${lms ? `<div class="card" style="margin-bottom:16px"><div class="card-head"><div><h2>Loan management system</h2><small>${lms.mode === 'live' ? `Live · ${esc(lms.baseUrl)}` : 'Sandbox LMS (simulated core banking)'} · last sync ${lms.lastSyncAt ? dt(lms.lastSyncAt) : 'never'}</small></div><button class="btn" id="lmssync">Sync with LMS</button></div>
      <p class="muted" style="margin:0">Books new facilities in the bank's LMS and pulls repayments back, so arrears show here the day they happen.${lr ? ` Last run: ${lr.facilitiesBooked} booked, ${lr.repaymentsApplied} repayments (${omr(lr.amountApplied, 3)}) applied, ${lr.overdue.length} overdue.` : ''}</p>
      ${lr && lr.overdue.length ? `<div class="alert red" style="margin:10px 0 0">Overdue: ${lr.overdue.map((o) => `${esc(o.ref)} (${esc(o.company)}, ${o.dpd} DPD)`).join(' · ')}</div>` : ''}</div>` : ''}
    <div class="card" id="t"></div>`);
  const sb = $('#lmssync', v);
  if (sb) sb.onclick = async () => { sb.disabled = true; sb.textContent = 'Syncing…'; try { const r = await POST('/bank/lms/sync'); toast(`LMS sync: ${r.repaymentsApplied} repayments applied`); render(); } catch (e) { toast(e.message, true); sb.disabled = false; } };
  $('#t', v).innerHTML = table([
    { h: 'Facility', v: (f) => `<b>${esc(f.ref)}</b><br><small>${esc(f.productName)}${f.lms_account_no ? ` · LMS ${esc(f.lms_account_no)}` : ''}</small>` },
    isBank ? { h: 'Customer', v: (f) => `${esc(f.companyName)}<br><small>CR ${esc(f.crNumber)}</small>` } : { h: 'Bank', v: (f) => esc(f.bankName) },
    { h: 'Principal', num: true, v: (f) => omr(f.principal) },
    { h: 'Rate', num: true, v: (f) => f.rate.toFixed(2) + '%' },
    { h: 'Outstanding', num: true, v: (f) => omr(f.outstanding) },
    { h: 'Next due', v: (f) => f.nextDue ? `${esc(f.nextDue.dueDate)}<br><small>${omr(f.nextDue.amount)}</small>` : '—' },
    { h: 'Grade', v: (f) => gradeChip(f.grade) },
    { h: 'Status', v: (f) => `${badge(f.status)}${f.dpd ? ` <small>${f.dpd} DPD</small>` : ''}` },
  ], facs, { onClick: true, emptyMsg: 'No facilities yet' });
  bindRows(v, facs, (f) => (location.hash = `${isBank ? '#/bank' : '#/sme'}/facilities/${f.id}`));
}

async function viewFacility(id) {
  const f = await GET(`/facilities/${id}`);
  const isBank = !!state.me.bank;
  const v = shell(`<div class="page-head"><div><h1>${esc(f.ref)} · ${esc(f.productName)}</h1><p>${esc(f.companyName)} · ${esc(f.bankName)} · ${f.structure === 'ISLAMIC' ? 'Islamic' : 'Conventional'}</p></div>
    <div class="row">${badge(f.status)}${isBank && f.status !== 'CLOSED' ? '<button class="btn accent" id="repay">Record repayment</button>' : ''}</div></div>
    <div class="grid g4">${kpi('Principal', omr(f.principal))}${kpi('Outstanding', omr(f.outstanding, 3), 'incl. profit / interest')}${kpi('Repaid', omr(f.repaid, 3))}${kpi('Maturity', esc(f.maturity_date), `${f.tenor_months} months @ ${f.rate.toFixed(2)}%`)}</div>
    <div class="grid g2" style="margin-top:16px"><div class="card"><h2>Repayment schedule</h2>${table([
      { h: '#', v: (e) => e.no }, { h: 'Due', v: (e) => esc(e.dueDate) }, { h: 'Principal', num: true, v: (e) => omr(e.principal, 3) },
      { h: 'Profit / interest', num: true, v: (e) => omr(e.profit, 3) }, { h: 'Total', num: true, v: (e) => omr(e.total, 3) },
      { h: 'Status', v: (e) => e.paid >= e.total - 0.001 ? `<span class="badge b-green">Paid${e.paidLate ? ' late' : ''}</span>` : e.dueDate < new Date().toISOString().slice(0, 10) ? '<span class="badge b-red">Overdue</span>' : e.paid > 0 ? '<span class="badge b-amber">Part-paid</span>' : '<span class="badge">Scheduled</span>' },
    ], f.schedule)}</div>
    <div class="card"><h2>Repayments received</h2>${table([{ h: 'Date', v: (r) => esc(r.paid_at) }, { h: 'Reference', v: (r) => esc(r.reference || '—') }, { h: 'Amount', num: true, v: (r) => omr(r.amount, 3) }], f.repayments, { emptyMsg: 'No repayments yet' })}
    ${isBank ? `<h4 style="margin-top:16px">Risk</h4><dl class="dl"><dt>Grade at origination</dt><dd>${gradeChip(f.grade)}</dd><dt>PD</dt><dd>${pct(f.pd, 2)}</dd><dt>LGD</dt><dd>${pct(f.lgd)}</dd><dt>Expected loss</dt><dd>${omr(f.expectedLoss)}</dd><dt>Days past due</dt><dd>${f.dpd}</dd></dl>` : ''}</div></div>`);
  const btn = $('#repay', v);
  if (btn) btn.onclick = () => modal({
    title: 'Record repayment', submitLabel: 'Record',
    body: `<label class="f"><span>Amount (OMR)</span><input name="amount" type="number" step="0.001" min="0.001" max="${f.outstanding}" value="${f.nextDue ? f.nextDue.amount : f.outstanding}" required></label>
      <label class="f"><span>Value date</span><input name="paidAt" type="date" value="${new Date().toISOString().slice(0, 10)}" required></label>
      <label class="f"><span>Reference</span><input name="reference" placeholder="e.g. collection account txn id"></label>`,
    onSubmit: async (fd) => { await POST(`/facilities/${f.id}/repayments`, Object.fromEntries(fd)); toast('Repayment recorded'); render(); },
  });
}

// ============================================================ Bank views
async function viewBankDashboard() {
  const d = await GET('/bank/dashboard');
  const t = d.totals, p = d.pipeline;
  const gradeColors = { A: 'var(--gA)', B: 'var(--gB)', C: 'var(--gC)', D: 'var(--gD)', E: 'var(--gE)' };
  const v = shell(`<div class="page-head"><div><h1>Portfolio dashboard</h1><p>${esc(state.me.bank.name)} · SME lending via Raseed</p></div><a class="btn" href="#/bank/pipeline">Open credit pipeline</a></div>
    <div class="grid g4">
      ${kpi('Awaiting decision', p.underReview + p.infoRequested, `${omr(p.pipelineAmount)} in pipeline`)}
      ${kpi('Approval rate', pct(t.approvalRate), `STP rate ${pct(t.stpRate)}`)}
      ${kpi('Avg time to decision', t.avgDecisionHours === null ? '—' : t.avgDecisionHours + ' h', 'submission → decision')}
      ${kpi('Avg application score', t.avgScore ?? '—', `${t.applications} applications`)}
      ${kpi('Disbursed (cumulative)', omr(t.disbursed))}
      ${kpi('Principal outstanding', omr(t.principalOutstanding), `${t.activeFacilities} active facilities`)}
      ${kpi('Overdue facilities', t.overdueFacilities)}
      ${kpi('Expected loss', omr(t.expectedLoss), t.principalOutstanding ? pct(t.expectedLoss / t.principalOutstanding, 2) + ' of outstanding' : '')}
    </div>
    <div class="grid g3" style="margin-top:16px">
      <div class="card"><h2>Outstanding by product</h2>${hbars(Object.entries(d.outstandingByProduct).sort((a, b) => b[1] - a[1]), { fmt: compact })}</div>
      <div class="card"><h2>Outstanding by grade</h2>${hbars(['A', 'B', 'C', 'D', 'E'].filter((g) => d.outstandingByGrade[g]).map((g) => [`Grade ${g}`, d.outstandingByGrade[g], gradeColors[g]]), { fmt: compact })}</div>
      <div class="card"><h2>Applications by grade</h2>${hbars(['A', 'B', 'C', 'D', 'E'].map((g) => [`Grade ${g}`, d.applicationsByGrade[g] || 0, gradeColors[g]]))}</div>
    </div>
    <div class="card" style="margin-top:16px"><h2>Pipeline by status</h2>${hbars(Object.entries(d.applicationsByStatus).map(([k, n]) => [STATUS[k] ? STATUS[k][0] : k, n]))}</div>`);
  return v;
}

async function viewPipeline() {
  const apps = await GET('/applications');
  const base = state.me.user.role === 'PLATFORM_ADMIN' ? '#/admin' : '#/bank';
  const v = shell(`<div class="page-head"><div><h1>${base === '#/admin' ? 'All applications' : 'Credit pipeline'}</h1><p>Applications scored by the Raseed engine, awaiting or past decision.</p></div></div>
    <div class="card"><div class="tabs" id="tabs"></div><div id="t"></div></div>`);
  const tabs = [['Pending', ['UNDER_REVIEW', 'INFO_REQUESTED']], ['Offers out', ['APPROVED', 'OFFER_ACCEPTED']], ['Booked', ['DISBURSED', 'CLOSED']], ['Declined / withdrawn', ['DECLINED', 'WITHDRAWN']], ['All', null]];
  let cur = 0;
  const draw = () => {
    $('#tabs', v).innerHTML = tabs.map(([l, s], i) => `<button class="${i === cur ? 'active' : ''}" data-i="${i}">${esc(l)} (${apps.filter((a) => !s || s.includes(a.status)).length})</button>`).join('');
    $$('#tabs button', v).forEach((b) => (b.onclick = () => { cur = Number(b.dataset.i); draw(); }));
    const rows = apps.filter((a) => !tabs[cur][1] || tabs[cur][1].includes(a.status));
    $('#t', v).innerHTML = table([
      { h: 'Reference', v: (a) => `<b>${esc(a.ref)}</b><br><small>${date(a.submitted_at)}</small>` },
      { h: 'Applicant', v: (a) => `${esc(a.company_name)}<br><small>${esc(a.sector)} · CR ${esc(a.cr_number)}</small>` },
      ...(base === '#/admin' ? [{ h: 'Bank', v: (a) => esc(a.bank_name) }] : []),
      { h: 'Product', v: (a) => `${esc(a.productName)}${a.structure === 'ISLAMIC' ? ' <span class="badge b-green">Islamic</span>' : ''}` },
      { h: 'Amount', num: true, v: (a) => omr(a.amount) },
      { h: 'Score', num: true, v: (a) => a.score ?? '—' },
      { h: 'Grade', v: (a) => gradeChip(a.grade) },
      { h: 'Engine', v: (a) => a.recommendation ? badge(a.recommendation) : '—' },
      { h: 'Status', v: (a) => `${badge(a.status)}${a.stp ? ' <span class="badge b-blue">STP</span>' : ''}` },
    ], rows, { onClick: true, emptyMsg: 'No applications in this view' });
    bindRows($('#t', v), rows, (a) => (location.hash = `${base}/applications/${a.id}`));
  };
  draw();
}

async function viewReview(id) {
  const [a, dat, audit] = await Promise.all([GET(`/applications/${id}`), GET(`/applications/${id}/data`), GET(`/applications/${id}/audit`)]);
  const s = a.scoring, m = s.metrics;
  const canDecide = ['UNDER_REVIEW', 'INFO_REQUESTED'].includes(a.status) && state.me.bank;
  const hard = s.flags.filter((f) => f.severity === 'HARD'), soft = s.flags.filter((f) => f.severity === 'SOFT');
  const recClass = { APPROVE: 'green', REFER: 'amber', DECLINE: 'red' }[s.recommendation];
  const v = shell(`<div class="page-head"><div><h1>${esc(a.company_name)}</h1><p>${esc(a.ref)} · ${esc(a.product.name)} · ${a.structure === 'ISLAMIC' ? 'Islamic (' + esc(a.product.islamicStructure) + ')' : 'Conventional'} · ${esc(a.sector)} · CR ${esc(a.cr_number)}</p></div>
    <div class="row">${badge(a.status)}${a.stp ? '<span class="badge b-blue">Straight-through</span>' : ''}${a.offer ? '<button class="btn ghost sm" id="letter">Offer letter ⇱</button>' : ''}</div></div>
    <div class="split"><div class="stack">
      <div class="card"><div class="score-head">
        <div style="text-align:center">${gauge(s.score, s.grade)}</div>
        <div><h4>Engine recommendation</h4><div class="alert ${recClass}" style="margin:6px 0"><b>${esc(s.recommendation)}</b>${s.recommendedAmount ? ` · up to ${omr(s.recommendedAmount)}` : ''}</div>
          <dl class="dl"><dt>Requested</dt><dd>${omr(a.amount)}</dd><dt>Tenor</dt><dd>${a.tenor_months} months</dd><dt>Recommended limit</dt><dd>${omr(s.limit.recommended)}</dd><dt>Risk-based rate</dt><dd>${s.pricing.rate.toFixed(2)}%</dd></dl></div>
        <div><dl class="dl"><dt>Grade</dt><dd>${gradeChip(s.grade)}</dd><dt>Probability of default</dt><dd>${pct(s.pd, 2)}</dd><dt>LGD (product)</dt><dd>${pct(s.lgd)}</dd>
          <dt>Expected loss</dt><dd>${omr(s.expectedLoss)}</dd><dt>Risk-adj. return</dt><dd>${omr(s.riskAdjustedReturn)}</dd>${m.dscrProForma !== undefined ? `<dt>Pro-forma DSCR</dt><dd>${m.dscrProForma ?? '—'}x</dd>` : ''}</dl></div></div>
        <p class="hint" style="margin-top:10px">Limit basis: ${esc(s.limit.basis)}. Pricing: base ${s.pricing.baseRate}% + grade ${s.pricing.gradeSpread}% + product/programme ${s.pricing.productSpread}%. Model ${esc(s.modelVersion)}, scored ${dt(s.scoredAt)}.</p>
        ${s.anchorUplift ? `<div class="alert blue" style="margin-top:8px">Anchor uplift: SME standalone score ${s.anchorUplift.smeScore} blended with anchor (${esc(s.anchorUplift.anchorRating)}) score ${s.anchorUplift.anchorScore} → ${s.anchorUplift.blended}</div>` : ''}</div>
      ${hard.length || soft.length ? `<div class="card"><h2>Policy flags</h2>${hard.map((f) => `<div class="alert red" style="margin-bottom:6px"><b>HARD STOP · ${esc(f.code)}</b> – ${esc(f.message)}</div>`).join('')}${soft.map((f) => `<div class="alert amber" style="margin-bottom:6px"><b>REFER · ${esc(f.code)}</b> – ${esc(f.message)}</div>`).join('')}</div>` : '<div class="alert green">No policy flags raised.</div>'}
      <div class="card ai-card" id="aimemo"><div class="card-head"><h2><span class="ai-tag">AI</span> Credit memo</h2>
        ${state.me.bank ? `<button class="btn sm ${a.aiMemo ? 'ghost' : 'accent'}" id="draftmemo">${a.aiMemo ? 'Redraft' : 'Draft with AI'}</button>` : ''}</div>
        <div id="memobody">${a.aiMemo ? `<div class="md-body">${mdToHtml(a.aiMemo.markdown)}</div><p class="hint">${a.aiMemo.generatedBy === 'ai' ? `Drafted by ${esc(a.aiMemo.model || 'Claude')}` : 'Template memo'} for ${esc(a.aiMemo.by)} on ${dt(a.aiMemo.at)}${a.aiMemo.scoreAtDraft !== s.score ? ' · <b>score has changed since this draft – redraft</b>' : ''}. Review before relying on it; the decision is yours.</p>` : `<p class="muted">An AI agent reads the scorecard, bank statements, VAT returns, bureau and trade data and drafts a credit memo with risks, mitigants and a recommendation for your review.${state.meta.aiEnabled ? '' : ' AI is not configured on this server, so a template memo will be produced.'}</p>`}</div></div>
      <div class="grid g2"><div class="card"><h2>Key risk drivers</h2>${s.reasons.negative.map((r) => `<div class="reason"><span class="dot" style="background:var(--danger)"></span><div>${esc(r.message)}<br><small>${esc(r.block)} · ${esc(r.value)}</small></div></div>`).join('') || empty('None')}</div>
        <div class="card"><h2>Key strengths</h2>${s.reasons.positive.map((r) => `<div class="reason"><span class="dot" style="background:var(--accent)"></span><div>${esc(r.message)}<br><small>${esc(r.block)} · ${esc(r.value)}</small></div></div>`).join('') || empty('None')}</div></div>
      <div class="card"><h2>Scorecard breakdown</h2>${s.blocks.map((b, i) => `<div style="margin-bottom:10px"><div class="hbar-row" style="margin-bottom:4px;cursor:pointer" data-blk="${i}"><span><b>${esc(b.label)}</b><br><small>weight ${pct(b.weight)}${b.available ? '' : ' · no data'}</small></span><div class="bar"><i style="width:${b.score}%;background:${scoreColor(b.score)}"></i></div><span class="num"><b>${b.score}</b> ▾</span></div>
        <div id="blk${i}" style="display:none;padding-left:10px">${b.factors.length ? table([{ h: 'Factor', v: (f) => esc(f.label) }, { h: 'Value', v: (f) => esc(f.display) }, { h: 'Score', num: true, v: (f) => `<span style="color:${scoreColor(f.score)};font-weight:700">${f.score}</span>` }, { h: 'Weight', num: true, v: (f) => pct(f.weight) }], b.factors) : empty('No data – neutral score applied')}</div></div>`).join('')}</div>
      <div class="card"><div class="tabs" id="dtabs"></div><div id="dview"></div></div>
    </div>
    <div class="stack">
      ${canDecide ? `<div class="card" id="decide"><h2>Credit decision</h2><form id="df">
        <label class="f"><span>Decision</span><select name="action"><option value="APPROVE">Approve as requested</option><option value="COUNTER" ${s.recommendedAmount && s.recommendedAmount < a.amount ? 'selected' : ''}>Approve with counter-offer</option><option value="REQUEST_INFO">Request information</option><option value="DECLINE" ${s.recommendation === 'DECLINE' ? 'selected' : ''}>Decline</option></select></label>
        <div id="terms"><div class="grid g2"><label class="f"><span>Amount (OMR)</span><input name="amount" type="number" value="${s.recommendedAmount && s.recommendedAmount < a.amount ? s.recommendedAmount : a.amount}" max="${a.amount}"></label>
        <label class="f"><span>Tenor (m)</span><input name="tenorMonths" type="number" value="${a.tenor_months}"></label></div>
        <label class="f"><span>Rate % p.a.</span><input name="rate" type="number" step="0.05" value="${s.pricing.rate}"></label>
        <label class="f"><span>Additional conditions (one per line)</span><textarea name="conditions" placeholder="e.g. Assignment of Ministry of Health contract"></textarea></label></div>
        <label class="f"><span>Credit comment / justification</span><textarea name="comment" placeholder="Required for declines, info requests and model overrides"></textarea></label>
        <button class="btn block" type="submit">Submit decision</button></form>
        <button class="btn ghost block sm" id="rescore" style="margin-top:8px">Re-run scoring with latest data</button></div>` : ''}
      ${a.status === 'OFFER_ACCEPTED' && state.me.bank ? `<div class="card"><h2>Disbursement</h2><p>Customer accepted the offer of <b>${omr(a.offer.amount)}</b>. Conditions precedent verified?</p><button class="btn accent block" id="disburse">Disburse & book facility</button></div>` : ''}
      ${a.facility && state.me.bank ? `<div class="card"><h2>Facility</h2><a href="#/bank/facilities/${a.facility.id}">${esc(a.facility.ref)} →</a></div>` : ''}
      ${a.decision ? `<div class="card"><h2>Decision</h2><dl class="dl"><dt>Action</dt><dd>${esc(a.decision.action)}</dd><dt>By</dt><dd>${esc(a.decision.by)}</dd><dt>At</dt><dd>${dt(a.decision.at)}</dd>${a.decision.overrideOfModel ? '<dt>Model override</dt><dd><span class="badge b-amber">Yes</span></dd>' : ''}</dl>${a.decision.comment ? `<p style="margin-top:8px">${esc(a.decision.comment)}</p>` : ''}</div>` : ''}
      ${offerCard(a)}
      <div class="card"><h2>Applicant</h2><dl class="dl"><dt>Years in business</dt><dd>${m.businessAgeYears}</dd><dt>Employees</dt><dd>${dat.company.employees}</dd><dt>City</dt><dd>${esc(dat.company.city)}</dd><dt>Owner</dt><dd>${esc(dat.company.owner_name || '—')}</dd><dt>Riyada card</dt><dd>${dat.company.riyada_card ? 'Yes' : 'No'}</dd>
        <dt>Annual turnover</dt><dd>${omr(m.annualTurnover)}</dd><dt>Avg monthly inflow</dt><dd>${omr(m.avgMonthlyInflow)}</dd><dt>Existing debt</dt><dd>${omr(m.existingExposure)}</dd></dl>
        <p class="muted" style="margin:10px 0 0">Purpose: ${esc(a.purpose || '—')}</p>
        ${a.invoices.length ? `<h4 style="margin-top:12px">Invoices</h4>${a.invoices.map((i) => `<div class="reason"><div><b>${esc(i.invoice_no)}</b> · ${esc(i.buyer_name)} ${i.confirmed_by_buyer ? badge('CONFIRMED') : ''}<br><small>${omr(i.amount)} · due ${esc(i.due_date)} · registry: ${i.registry ? esc(i.registry.status) : 'n/a'}</small></div></div>`).join('')}` : ''}
        ${a.program ? `<h4 style="margin-top:12px">Programme</h4><p>${esc(a.program.name)}<br><small>Anchor ${esc(a.program.anchor_name)} (${esc(a.program.anchor_rating)}) · headroom ${omr(a.program.remaining)}</small></p>` : ''}</div>
      <div class="card"><h2>Audit trail</h2><ul class="timeline">${audit.map((x) => `<li><b>${esc(x.action.replace(/_/g, ' ').toLowerCase())}</b><br><small>${dt(x.at)} · ${esc(x.actor)}</small></li>`).join('')}</ul></div>
    </div></div>`);

  $$('[data-blk]', v).forEach((el) => (el.onclick = () => { const d = $('#blk' + el.dataset.blk, v); d.style.display = d.style.display === 'none' ? 'block' : 'none'; }));
  const dtypes = dat.sources.filter((x) => x.status === 'CONNECTED').map((x) => x.type);
  let curT = dtypes[0];
  const drawData = () => {
    $('#dtabs', v).innerHTML = dtypes.map((t) => `<button class="${t === curT ? 'active' : ''}" data-t="${t}">${esc(state.meta.dataSources[t].label)}</button>`).join('');
    $$('#dtabs button', v).forEach((b) => (b.onclick = () => { curT = b.dataset.t; drawData(); }));
    $('#dview', v).innerHTML = curT ? sourceDetail(curT, dat.data[curT]) : empty('No data connected');
  };
  drawData();
  const lt = $('#letter', v); if (lt) lt.onclick = () => openOfferLetter(a.id);
  const dm = $('#draftmemo', v);
  if (dm) dm.onclick = async () => {
    dm.disabled = true; dm.textContent = 'Drafting…';
    $('#memobody', v).innerHTML = '<div class="spinner"></div><p class="muted" style="text-align:center">The AI agent is reading the file. This can take up to a minute.</p>';
    try { await POST(`/applications/${a.id}/ai-memo`); toast('Credit memo drafted'); render(); }
    catch (e) { toast(e.message, true); render(); }
  };
  const df = $('#df', v);
  if (df) {
    const sync = () => { $('#terms', v).style.display = ['APPROVE', 'COUNTER'].includes(df.action.value) ? '' : 'none'; df.amount.disabled = df.action.value === 'APPROVE'; if (df.action.value === 'APPROVE') df.amount.value = a.amount; };
    df.action.onchange = sync; sync();
    df.onsubmit = async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(df));
      fd.action = df.action.value;
      fd.conditions = (fd.conditions || '').split('\n').map((x) => x.trim()).filter(Boolean);
      try { await POST(`/applications/${a.id}/decision`, fd); toast('Decision recorded'); render(); } catch (err) { toast(err.message, true); }
    };
    $('#rescore', v).onclick = async () => { try { await POST(`/applications/${a.id}/rescore`); toast('Re-scored with latest data'); render(); } catch (err) { toast(err.message, true); } };
  }
  const db = $('#disburse', v);
  if (db) db.onclick = () => modal({ title: 'Disburse facility', body: `<p>Book and disburse <b>${omr(a.offer.amount)}</b> to ${esc(a.company_name)}? The repayment schedule will be generated and financed invoices marked in the registry.</p>`, submitLabel: 'Disburse', onSubmit: async () => { const f = await POST(`/applications/${a.id}/disburse`); toast(`Facility ${f.ref} booked`); location.hash = `#/bank/facilities/${f.id}`; } });
}

async function viewPrograms() {
  const isAdmin = state.me.user.role === 'BANK_ADMIN';
  const [programs, anchors] = await Promise.all([GET('/programs'), isAdmin ? GET('/anchors') : Promise.resolve([])]);
  const v = shell(`<div class="page-head"><div><h1>Supply-chain programmes</h1><p>Anchor-led reverse factoring and dealer finance programmes.</p></div>${isAdmin ? '<button class="btn accent" id="new">New programme</button>' : ''}</div><div class="stack" id="list"></div>`);
  $('#list', v).innerHTML = programs.map((p) => `<div class="card"><div class="card-head"><div><h2>${esc(p.name)}</h2><small>${esc(p.type === 'REVERSE_FACTORING' ? 'Reverse factoring' : 'Dealer finance')} · anchor ${esc(p.anchor_name)} (rating ${esc(p.anchor_rating)})</small></div>${badge(p.status)}</div>
    <div class="grid g4">${kpi('Programme limit', omr(p.program_limit))}${kpi('Utilised', omr(p.utilised), pct(p.utilised / p.program_limit, 1))}${kpi('Pricing', `base + ${p.spread}%`, `advance ${pct(p.advance_rate)}`)}${kpi('Max tenor', p.max_tenor_days + ' days')}</div>
    <div class="bar" style="margin:14px 0"><i style="width:${Math.min(100, (p.utilised / p.program_limit) * 100)}%;background:var(--accent)"></i></div>
    <div class="row between"><h4 style="margin:0">Members (${p.memberCompanies.length})</h4>${isAdmin ? `<button class="btn ghost sm" data-add="${p.id}">Onboard member</button>` : ''}</div>
    ${table([{ h: 'Company', v: (c) => esc(c.name) }, { h: 'CR', v: (c) => esc(c.cr_number) }, { h: 'Sector', v: (c) => esc(c.sector) }], p.memberCompanies, { emptyMsg: 'No members yet' })}</div>`).join('') || `<div class="card">${empty('No programmes yet')}</div>`;
  $$('[data-add]', v).forEach((b) => (b.onclick = () => modal({ title: 'Onboard programme member', submitLabel: 'Add member', body: '<label class="f"><span>SME CR number</span><input name="crNumber" required pattern="\\d{7}"></label>', onSubmit: async (fd) => { await POST(`/programs/${b.dataset.add}/members`, Object.fromEntries(fd)); toast('Member onboarded'); render(); } })));
  const nb = $('#new', v);
  if (nb) nb.onclick = () => modal({
    title: 'New supply-chain programme', submitLabel: 'Create programme',
    body: `<label class="f"><span>Anchor</span><select name="anchorCompanyId">${anchors.map((x) => `<option value="${x.id}">${esc(x.name)} (${esc(x.anchor_rating)})</option>`).join('')}</select></label>
      <label class="f"><span>Type</span><select name="type"><option value="REVERSE_FACTORING">Reverse factoring (supplier finance)</option><option value="DEALER_FIN">Dealer / distributor finance</option></select></label>
      <label class="f"><span>Programme name</span><input name="name" placeholder="Optional"></label>
      <div class="grid g2"><label class="f"><span>Programme limit (OMR)</span><input name="programLimit" type="number" required value="1000000"></label><label class="f"><span>Spread over base %</span><input name="spread" type="number" step="0.05" required value="1.0"></label></div>
      <div class="grid g2"><label class="f"><span>Advance rate (0–1)</span><input name="advanceRate" type="number" step="0.01" min="0.1" max="1" required value="0.9"></label><label class="f"><span>Max tenor (days)</span><input name="maxTenorDays" type="number" required value="120"></label></div>`,
    onSubmit: async (fd) => { await POST('/programs', Object.fromEntries(fd)); toast('Programme created'); render(); },
  });
}

async function viewBankConfig() {
  const cfg = await GET('/bank/config');
  const c = cfg.config;
  const products = state.meta.products;
  const v = shell(`<div class="page-head"><div><h1>Products & credit policy</h1><p>Configure ${esc(cfg.name)}'s product shelf, policy rules and scorecard. Changes apply to new scoring runs immediately.</p></div><button class="btn accent" id="save">Save configuration</button></div>
    <form id="cf"><div class="card"><h2>Product shelf</h2><div class="table-wrap"><table class="t"><thead><tr><th>Product</th><th>Enabled</th><th>Min OMR</th><th>Max OMR</th><th>Min tenor</th><th>Max tenor</th><th>Spread %</th><th>Fee %</th><th>Min grade</th></tr></thead><tbody>
    ${products.map((p) => { const x = c.products[p.code]; return `<tr><td><b>${esc(p.name)}</b><br><small>${esc(p.category)}</small></td>
      <td><input type="checkbox" style="width:auto" data-p="${p.code}" data-k="enabled" ${x.enabled ? 'checked' : ''}></td>
      ${['minAmount', 'maxAmount', 'minTenor', 'maxTenor', 'productSpread', 'processingFeePct'].map((k) => `<td><input type="number" step="any" style="width:96px" data-p="${p.code}" data-k="${k}" value="${x[k]}"></td>`).join('')}
      <td><select data-p="${p.code}" data-k="minGrade" style="width:64px">${['A', 'B', 'C', 'D', 'E'].map((g) => `<option ${g === x.minGrade ? 'selected' : ''}>${g}</option>`).join('')}</select></td></tr>`; }).join('')}
    </tbody></table></div></div>
    <div class="grid g2" style="margin-top:16px"><div class="card"><h2>Credit policy</h2>
      <div class="grid g2"><label class="f"><span>Base rate % (cost of funds)</span><input name="baseRate" type="number" step="0.05" value="${cfg.baseRate}"></label>
      <label class="f"><span>Min business age (yrs)</span><input data-pol="minBusinessAgeYears" type="number" step="0.5" value="${c.policy.minBusinessAgeYears}"></label>
      <label class="f"><span>Min bureau score</span><input data-pol="minBureauScore" type="number" value="${c.policy.minBureauScore}"></label>
      <label class="f"><span>Max DPD in 12m</span><input data-pol="maxDpd12m" type="number" value="${c.policy.maxDpd12m}"></label>
      <label class="f"><span>Max returned cheques</span><input data-pol="maxBouncedCheques" type="number" value="${c.policy.maxBouncedCheques}"></label>
      <label class="f"><span>Min DSCR (term)</span><input data-pol="minDSCR" type="number" step="0.05" value="${c.policy.minDSCR}"></label>
      <label class="f"><span>Max buyer concentration</span><input data-pol="maxBuyerConcentration" type="number" step="0.05" value="${c.policy.maxBuyerConcentration}"></label>
      <label class="f"><span>Auto-approve up to (OMR)</span><input data-pol="autoApproveMaxAmount" type="number" value="${c.policy.autoApproveMaxAmount}"></label></div>
      <label class="f"><span>Auto-approve grades (STP)</span><input data-pol-list="autoApproveGrades" value="${esc(c.policy.autoApproveGrades.join(','))}"></label>
      <label class="f"><span>Excluded sectors (comma-separated)</span><input data-pol-list="excludedSectors" value="${esc(c.policy.excludedSectors.join(', '))}"></label></div>
    <div class="card"><h2>Scorecard</h2><h4>Block weights (auto-normalised)</h4>
      <div class="grid g2">${Object.entries(c.scorecard.weights).map(([k, w]) => `<label class="f"><span>${esc(k)}</span><input data-w="${k}" type="number" step="0.01" value="${w}"></label>`).join('')}</div>
      <h4>Grade cut-offs (min score)</h4><div class="grid g4">${['A', 'B', 'C', 'D'].map((g) => `<label class="f"><span>${g}</span><input data-cut="${g}" type="number" value="${c.scorecard.gradeCutoffs[g]}"></label>`).join('')}</div>
      <h4>Grade spreads (% over base)</h4><div class="grid g4">${['A', 'B', 'C', 'D', 'E'].map((g) => `<label class="f"><span>${g}</span><input data-spr="${g}" type="number" step="0.05" value="${c.scorecard.gradeSpreads[g]}"></label>`).join('')}</div></div></div></form>`);
  $('#save', v).onclick = async () => {
    const f = $('#cf', v);
    const num = (el) => Number(el.value);
    const out = { products: {}, policy: {}, scorecard: { weights: {}, gradeCutoffs: {}, gradeSpreads: {} } };
    $$('[data-p]', f).forEach((el) => { const p = (out.products[el.dataset.p] ||= {}); p[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.dataset.k === 'minGrade' ? el.value : num(el); });
    $$('[data-pol]', f).forEach((el) => (out.policy[el.dataset.pol] = num(el)));
    $$('[data-pol-list]', f).forEach((el) => (out.policy[el.dataset.polList] = el.value.split(',').map((x) => x.trim()).filter(Boolean)));
    $$('[data-w]', f).forEach((el) => (out.scorecard.weights[el.dataset.w] = num(el)));
    $$('[data-cut]', f).forEach((el) => (out.scorecard.gradeCutoffs[el.dataset.cut] = num(el)));
    $$('[data-spr]', f).forEach((el) => (out.scorecard.gradeSpreads[el.dataset.spr] = num(el)));
    try { await PUT('/bank/config', { config: out, baseRate: num(f.baseRate) }); toast('Configuration saved'); render(); } catch (e) { toast(e.message, true); }
  };
}

// ============================================================ Anchor views
async function viewAnchor(tab = 'overview') {
  const d = await GET('/anchor/overview');
  const suppliers = [...new Map(d.programs.flatMap((p) => p.memberCompanies).map((c) => [c.id, c])).values()];
  const pending = d.invoices.filter((i) => i.status === 'OPEN' && !i.confirmed_by_buyer);
  const v = shell(`<div class="page-head"><div><h1>${esc(d.company.name)}</h1><p>Anchor portal · help your suppliers and distributors get paid early.</p></div>
    <div class="row"><button class="btn ghost" id="invite">Onboard supplier</button><button class="btn accent" id="upload">Upload approved payable</button></div></div>
    ${pending.length ? `<div class="alert amber">${pending.length} supplier invoice(s) addressed to you await confirmation.</div>` : ''}
    ${tab === 'overview' ? `<div class="grid g4">${kpi('Programmes', d.programs.length)}${kpi('Onboarded suppliers', suppliers.length)}${kpi('Invoices financed', d.invoices.filter((i) => ['FINANCED', 'PAID'].includes(i.status)).length)}${kpi('Confirmed payables', omr(d.invoices.filter((i) => i.confirmed_by_buyer).reduce((s, i) => s + i.amount, 0)))}</div>
    ${d.programs.map((p) => `<div class="card" style="margin-top:16px"><div class="card-head"><div><h2>${esc(p.name)}</h2><small>with ${esc(p.bank_name)} · ${p.type === 'REVERSE_FACTORING' ? 'Reverse factoring' : 'Dealer finance'}</small></div><span class="badge b-green">${esc(p.status)}</span></div>
      <dl class="dl"><dt>Programme limit</dt><dd>${omr(p.program_limit)}</dd><dt>Utilised</dt><dd>${omr(p.utilised)} (${pct(p.utilised / p.program_limit, 1)})</dd><dt>Supplier pricing</dt><dd>base + ${p.spread}%</dd></dl>
      <div class="bar" style="margin-top:10px"><i style="width:${Math.min(100, (p.utilised / p.program_limit) * 100)}%;background:var(--accent)"></i></div>
      <h4 style="margin-top:14px">Members</h4>${table([{ h: 'Company', v: (c) => esc(c.name) }, { h: 'CR', v: (c) => esc(c.cr_number) }, { h: 'Sector', v: (c) => esc(c.sector) }], p.memberCompanies)}</div>`).join('')}` : ''}
    ${tab === 'invoices' ? `<div class="card" id="inv"></div>` : ''}`);
  if (tab === 'invoices') {
    $('#inv', v).innerHTML = table([
      { h: 'Invoice', v: (i) => `<b>${esc(i.invoice_no)}</b>` }, { h: 'Supplier', v: (i) => esc(i.supplierName) },
      { h: 'Due', v: (i) => esc(i.due_date) }, { h: 'Amount', num: true, v: (i) => omr(i.amount) },
      { h: 'Source', v: (i) => i.source === 'ANCHOR' ? 'Uploaded by you' : 'Supplier' },
      { h: 'Status', v: (i) => badge(i.status) },
      { h: '', v: (i) => i.status === 'OPEN' && !i.confirmed_by_buyer ? `<button class="btn sm accent" data-confirm="${i.id}">Confirm</button>` : '' },
    ], d.invoices, { emptyMsg: 'No invoices yet' });
    $$('[data-confirm]', v).forEach((b) => (b.onclick = async () => { try { await POST(`/anchor/invoices/${b.dataset.confirm}/confirm`); toast('Invoice confirmed – supplier can now request early payment'); render(); } catch (e) { toast(e.message, true); } }));
  }
  $('#upload', v).onclick = () => modal({
    title: 'Upload approved payable', submitLabel: 'Upload & confirm',
    body: `<p class="muted">Approved payables become available to the supplier for early payment under your programme.</p>
      <label class="f"><span>Supplier</span><select name="supplierCr">${suppliers.map((c) => `<option value="${esc(c.cr_number)}">${esc(c.name)}</option>`).join('')}</select></label>
      <div class="grid g2"><label class="f"><span>Invoice / PO number</span><input name="invoiceNo" required></label><label class="f"><span>Amount (OMR)</span><input name="amount" type="number" step="0.001" required></label></div>
      <div class="grid g2"><label class="f"><span>Invoice date</span><input name="issueDate" type="date" required value="${new Date().toISOString().slice(0, 10)}"></label><label class="f"><span>Payment due date</span><input name="dueDate" type="date" required></label></div>`,
    onSubmit: async (fd) => { await POST('/anchor/payables', Object.fromEntries(fd)); toast('Payable uploaded & confirmed'); if (location.hash === '#/anchor/invoices') render(); else location.hash = '#/anchor/invoices'; },
  });
  $('#invite', v).onclick = () => modal({
    title: 'Onboard supplier / distributor', submitLabel: 'Onboard',
    body: `<label class="f"><span>Programme</span><select name="program">${d.programs.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
      <label class="f"><span>Supplier CR number</span><input name="crNumber" required pattern="\\d{7}"></label><p class="hint">The supplier must have registered on Raseed.</p>`,
    onSubmit: async (fd) => { await POST(`/programs/${fd.get('program')}/members`, { crNumber: fd.get('crNumber') }); toast('Supplier onboarded'); render(); },
  });
}

// ============================================================ Platform admin
async function viewAdmin() {
  const d = await GET('/admin/overview');
  const v = shell(`<div class="page-head"><div><h1>Platform overview</h1><p>All partner institutions on Raseed.</p></div></div>
    <div class="grid g4">${kpi('Partner banks', d.banks.length)}${kpi('SMEs', d.companies)}${kpi('Anchors', d.anchors)}${kpi('Applications', d.applications)}</div>
    <div class="card" style="margin-top:16px"><h2>Partner banks</h2><div id="banks"></div></div>`);
  $('#banks', v).innerHTML = table([
    { h: 'Bank', v: (b) => `${bankPill(b.name, b.color)}${b.isIslamic ? ' <span class="badge b-green">Islamic</span>' : ''}` },
    { h: 'Applications', num: true, v: (b) => b.applications }, { h: 'Approval', num: true, v: (b) => pct(b.approvalRate) }, { h: 'STP', num: true, v: (b) => pct(b.stpRate) },
    { h: 'Disbursed', num: true, v: (b) => omr(b.disbursed) }, { h: 'Outstanding', num: true, v: (b) => omr(b.principalOutstanding) }, { h: 'Exp. loss', num: true, v: (b) => omr(b.expectedLoss) },
  ], d.banks);
}
async function viewRegistry() {
  const d = await GET('/admin/overview');
  const v = shell(`<div class="page-head"><div><h1>Invoice registry</h1><p>Cross-bank register of invoice fingerprints. An invoice locked by one bank cannot be financed by another.</p></div></div><div class="card" id="t"></div>`);
  $('#t', v).innerHTML = table([
    { h: 'Fingerprint', v: (r) => `<span class="mono">${esc(r.fingerprint.slice(0, 16))}…</span>` },
    { h: 'Invoice', v: (r) => `<b>${esc(r.invoice_no)}</b><br><small>${esc(r.supplier_name)} → ${esc(r.buyer_name)}</small>` },
    { h: 'Amount', num: true, v: (r) => omr(r.amount) }, { h: 'Bank', v: (r) => esc(r.bank_id) },
    { h: 'Status', v: (r) => badge(r.status) }, { h: 'Registered', v: (r) => dt(r.registered_at) },
  ], d.registry, { emptyMsg: 'Registry is empty' });
}
async function viewAudit() {
  const rows = await GET('/admin/audit');
  const v = shell(`<div class="page-head"><div><h1>Audit log</h1><p>Every consent, score, decision and disbursement is recorded.</p></div></div><div class="card" id="t"></div>`);
  $('#t', v).innerHTML = table([
    { h: 'Time', v: (r) => dt(r.at) }, { h: 'Actor', v: (r) => esc(r.actor) }, { h: 'Bank', v: (r) => esc(r.bank_id || '—') },
    { h: 'Action', v: (r) => `<b>${esc(r.action)}</b>` }, { h: 'Entity', v: (r) => r.entity ? `${esc(r.entity)} #${esc(r.entity_id)}` : '—' },
    { h: 'Details', v: (r) => r.details ? `<span class="mono" style="font-size:11px">${esc(JSON.stringify(r.details).slice(0, 120))}</span>` : '' },
  ], rows);
}

// ============================================================ Anchor ERP sync
const OUTCOME = { READY: ['Ready', 'b-green'], IMPORTED: ['Published', 'b-dark'], DUPLICATE: ['Already on Raseed', ''], SKIPPED: ['Skipped', 'b-amber'], NOT_ONBOARDED: ['Supplier not onboarded', 'b-amber'], UNKNOWN_SUPPLIER: ['Unknown supplier', 'b-red'], ERROR: ['Error', 'b-red'] };
async function viewAnchorErp() {
  const conns = await GET('/anchor/erp');
  const sap = conns.find((c) => c.kind === 'SAP');
  const st = (state.erp = state.erp || { preview: null, source: null, csvText: null });
  const v = shell(`<div class="page-head"><div><h1>ERP sync</h1><p>Pull approved payables from your ERP and publish them to your suppliers for early payment. Nothing is published until you confirm.</p></div></div>
    <div class="grid g2">
      <div class="card"><div class="card-head"><h2>SAP S/4HANA</h2><span class="badge ${sap.live ? 'b-green' : 'b-blue'}">${sap.live ? 'Live' : 'Sandbox'}</span></div>
        <p class="muted">Reads supplier invoices (A_SupplierInvoice) that are posted and not blocked for payment. Last sync: ${sap.lastSyncAt ? dt(sap.lastSyncAt) : 'never'}.</p>
        <h4>SAP vendor codes → supplier CR numbers</h4><textarea id="smap" rows="4" class="mono">${esc(Object.entries(sap.supplierMap).map(([k, val]) => `${k}=${val}`).join('\n'))}</textarea>
        <div class="row" style="margin-top:10px"><button class="btn ghost sm" id="savemap">Save mapping</button><button class="btn" id="sapprev">Preview from SAP</button></div></div>
      <div class="card"><div class="card-head"><h2>Any ERP: CSV export</h2><span class="badge"><span class="ai-tag">AI</span> column mapping</span></div>
        <p class="muted">Export open payables from Oracle, Odoo, Dynamics, Tally or Excel as CSV. Columns are matched automatically; unusual layouts are mapped by AI.</p>
        <label class="f"><span>CSV file (up to 2 MB)</span><input type="file" id="csv" accept=".csv,text/csv"></label></div>
    </div>
    <div id="prev" style="margin-top:16px"></div>`);
  const drawPreview = () => {
    const p = st.preview;
    if (!p) return;
    const ready = p.rows.filter((r) => r.outcome === 'READY');
    $('#prev', v).innerHTML = `<div class="card"><div class="card-head"><div><h2>${p.imported !== undefined ? 'Sync result' : 'Preview'} · ${esc(p.source)}</h2><small>${p.mapping ? `Columns mapped by ${esc(p.mappedBy)}: ${Object.entries(p.mapping).map(([k, c]) => `${esc(k)} ← "${esc(c)}"`).join(', ')}` : 'SAP OData'}</small></div>
      ${ready.length ? `<button class="btn accent" id="publish">Publish ${ready.length} invoice(s) · ${omr(ready.reduce((a, r) => a + r.amount, 0))}</button>` : ''}</div>
      ${p.missing && p.missing.length ? `<div class="alert red">Could not find columns for: ${p.missing.map(esc).join(', ')}. Check the export.</div>` : ''}
      ${table([
        { h: 'Supplier', v: (r) => `${esc(r.supplierName || r.supplierId || '—')}${r.supplierCr ? `<br><small>CR ${esc(r.supplierCr)}</small>` : ''}` },
        { h: 'Invoice', v: (r) => `<b>${esc(r.invoiceNo)}</b>${r.erpRef ? `<br><small>${esc(r.erpRef)}</small>` : ''}` },
        { h: 'Due', v: (r) => esc(r.dueDate || '—') },
        { h: 'Amount', num: true, v: (r) => Number.isFinite(r.amount) ? omr(r.amount, 3) : '—' },
        { h: 'Outcome', v: (r) => `<span class="badge ${OUTCOME[r.outcome][1]}">${OUTCOME[r.outcome][0]}</span><br><small>${esc(r.reason || '')}</small>` },
      ], p.rows, { emptyMsg: 'No payables found' })}</div>`;
    const pub = $('#publish', v);
    if (pub) pub.onclick = () => modal({ title: 'Publish payables', body: `<p>Publish <b>${ready.length}</b> approved invoice(s) to your suppliers as confirmed by ${esc(state.me.company.name)}? Suppliers can then request early payment from the programme bank.</p>`, submitLabel: 'Publish', onSubmit: async () => {
      const r = await POST('/anchor/erp/import', { source: st.source, csvText: st.csvText, mapping: st.preview.mapping || undefined });
      st.preview = { ...r, mapping: st.preview.mapping, mappedBy: st.preview.mappedBy }; toast(`${r.imported} invoice(s) published`); drawPreview();
    } });
  };
  const preview = async (source, csvText) => {
    $('#prev', v).innerHTML = '<div class="card"><div class="spinner"></div></div>';
    try { st.source = source; st.csvText = csvText || null; st.preview = await POST('/anchor/erp/preview', { source, csvText }); drawPreview(); }
    catch (e) { $('#prev', v).innerHTML = ''; toast(e.message, true); }
  };
  $('#sapprev', v).onclick = () => preview('SAP');
  $('#savemap', v).onclick = async () => {
    const map = Object.fromEntries($('#smap', v).value.split('\n').map((l) => l.split('=').map((x) => x.trim())).filter((x) => x.length === 2 && x[0]));
    try { await PUT('/anchor/erp/supplier-map', { source: 'SAP', supplierMap: map }); toast('Mapping saved'); } catch (e) { toast(e.message, true); }
  };
  $('#csv', v).onchange = (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (file.size > 2 * 1024 * 1024) return toast('CSV is larger than 2 MB', true);
    const r = new FileReader(); r.onload = () => preview('CSV', String(r.result)); r.readAsText(file);
  };
  drawPreview();
}

// ============================================================ Admin: sales leads
async function viewLeads() {
  const rows = await GET('/admin/leads');
  const v = shell(`<div class="page-head"><div><h1>Sales leads</h1><p>Prospects captured by the sales agent and the booking form, with their meetings (Muscat time).</p></div></div><div class="card" id="t"></div>`);
  $('#t', v).innerHTML = table([
    { h: 'Captured', v: (r) => dt(r.created_at) },
    { h: 'Prospect', v: (r) => `<b>${esc(r.name)}</b>${r.role ? `, ${esc(r.role)}` : ''}<br><small>${esc(r.company || '—')}</small>` },
    { h: 'Segment', v: (r) => `<span class="badge">${esc(r.segment || '—')}</span>` },
    { h: 'Contact', v: (r) => `${esc(r.email || '')}${r.phone ? `<br>${esc(r.phone)}` : ''}` },
    { h: 'Meeting', v: (r) => r.starts_at ? `<b>${esc(r.starts_at.replace('T', ' '))}</b><br><small>${esc(r.topic || '')}</small>` : '—' },
    { h: 'Channel', v: (r) => esc(r.channel) },
    { h: 'Notes', v: (r) => `<small>${esc(r.notes || '')}</small>` },
  ], rows, { emptyMsg: 'No leads yet' });
}

// ============================================================ router
const ROUTES = [
  [/^#\/login$/, viewLogin, null],
  [/^#\/register$/, viewRegister, null],
  [/^#\/sme$/, viewSmeHome, ['SME']],
  [/^#\/sme\/marketplace$/, viewSmeMarketplace, ['SME']],
  [/^#\/sme\/apply$/, viewSmeApply, ['SME']],
  [/^#\/sme\/applications$/, viewSmeApplications, ['SME']],
  [/^#\/sme\/applications\/(\d+)$/, viewSmeApplication, ['SME']],
  [/^#\/sme\/invoices$/, viewSmeInvoices, ['SME']],
  [/^#\/sme\/data$/, viewSmeData, ['SME']],
  [/^#\/sme\/facilities$/, () => facilitiesView('/sme/facilities', 'My facilities', 'Your active and closed financing facilities.'), ['SME']],
  [/^#\/sme\/facilities\/(\d+)$/, viewFacility, ['SME']],
  [/^#\/bank$/, viewBankDashboard, ['BANK_OFFICER', 'BANK_ADMIN']],
  [/^#\/bank\/pipeline$/, viewPipeline, ['BANK_OFFICER', 'BANK_ADMIN']],
  [/^#\/bank\/applications\/(\d+)$/, viewReview, ['BANK_OFFICER', 'BANK_ADMIN']],
  [/^#\/bank\/facilities$/, () => facilitiesView('/bank/facilities', 'Facilities', 'Booked SME facilities originated through Raseed.'), ['BANK_OFFICER', 'BANK_ADMIN']],
  [/^#\/bank\/facilities\/(\d+)$/, viewFacility, ['BANK_OFFICER', 'BANK_ADMIN']],
  [/^#\/bank\/programs$/, viewPrograms, ['BANK_OFFICER', 'BANK_ADMIN']],
  [/^#\/bank\/config$/, viewBankConfig, ['BANK_ADMIN']],
  [/^#\/anchor$/, () => viewAnchor('overview'), ['ANCHOR']],
  [/^#\/anchor\/invoices$/, () => viewAnchor('invoices'), ['ANCHOR']],
  [/^#\/anchor\/erp$/, viewAnchorErp, ['ANCHOR']],
  [/^#\/admin$/, viewAdmin, ['PLATFORM_ADMIN']],
  [/^#\/admin\/pipeline$/, viewPipeline, ['PLATFORM_ADMIN']],
  [/^#\/admin\/applications\/(\d+)$/, viewReview, ['PLATFORM_ADMIN']],
  [/^#\/admin\/registry$/, viewRegistry, ['PLATFORM_ADMIN']],
  [/^#\/admin\/audit$/, viewAudit, ['PLATFORM_ADMIN']],
  [/^#\/admin\/leads$/, viewLeads, ['PLATFORM_ADMIN']],
];

async function render() {
  $('#modal-root').innerHTML = '';
  if (!state.meta) state.meta = await GET('/meta');
  if (state.token && !state.me) { try { state.me = await GET('/me'); } catch { state.token = null; } }
  const hash = (location.hash || '').split('?')[0];
  if (!state.me && !['#/login', '#/register'].includes(hash)) { location.hash = '#/login'; return; }
  if (state.me && (!hash || hash === '#/' || hash === '#/login' || hash === '#/register')) { location.hash = HOME[state.me.user.role]; return; }
  const r = ROUTES.find(([re]) => re.test(hash));
  if (!r || (r[2] && !r[2].includes(state.me.user.role))) { location.hash = state.me ? HOME[state.me.user.role] : '#/login'; return; }
  const m = hash.match(r[0]);
  const view = $('#view');
  if (view) view.innerHTML = '<div class="spinner"></div>';
  try { await r[1](m[1]); window.scrollTo(0, 0); }
  catch (e) {
    const tgt = $('#view') || $('#app');
    tgt.innerHTML = `<div class="alert red">${esc(e.message)}</div>`;
  }
}
window.addEventListener('hashchange', render);
render();
