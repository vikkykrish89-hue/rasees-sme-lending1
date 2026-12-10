'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const ai = require('../src/ai');
const { createApp } = require('../src/server');
const { seed, DEMO_PASSWORD } = require('../src/seed');

let server, base;
test.before(async () => {
  db.open(':memory:');
  seed();
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => server.close());

async function call(method, path, token, body) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}
const login = async (email) => (await call('POST', '/auth/login', null, { email, password: DEMO_PASSWORD })).body.token;
const appId = (ref) => db.one('SELECT id FROM applications WHERE ref = ?', ref).id;

test('without an API key: template memo and a clear Copilot message', async () => {
  ai.setClient(null);
  const officer = await login('officer@gulfhorizon.bank');
  const r = await call('POST', `/applications/${appId('APP-2026-00005')}/ai-memo`, officer);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.generatedBy, 'template');
  assert.match(r.body.markdown, /## Summary/);
  assert.match(r.body.markdown, /DECLINE/);
  const sme = await login('khalid@alwadi.om');
  const c = await call('POST', '/sme/copilot', sme, { messages: [{ role: 'user', content: 'Hi' }] });
  assert.equal(c.status, 200);
  assert.match(c.body.reply, /not configured/);
});

test('credit memo: grounded payload, injection guard, stored, audited and hidden from SMEs', async () => {
  let sent;
  ai.setClient({ beta: { messages: { create: async (p) => { sent = p; return { model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: '## Summary\n- Decline recommended.' }] }; } } } });
  const officer = await login('officer@gulfhorizon.bank');
  const id = appId('APP-2026-00005');
  const r = await call('POST', `/applications/${id}/ai-memo`, officer);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.generatedBy, 'ai');
  assert.equal(sent.model, 'claude-opus-5-5');
  assert.match(sent.system, /strictly as data/);
  assert.match(sent.messages[0].content, /APP-2026-00005/);
  assert.match(sent.messages[0].content, /bankStatements/);
  const full = await call('GET', `/applications/${id}`, officer);
  assert.equal(full.body.aiMemo.markdown, '## Summary\n- Decline recommended.');
  const sme = await login('salim@nizwabuild.om');
  const mine = await call('GET', `/applications/${id}`, sme);
  assert.equal(mine.body.aiMemo, undefined, 'SME must not see the internal memo');
  assert.equal((await call('POST', `/applications/${id}/ai-memo`, sme)).status, 403);
  const other = await login('officer@alsahel.bank');
  assert.equal((await call('POST', `/applications/${id}/ai-memo`, other)).status, 404, 'other bank cannot draft');
  assert.ok(db.one("SELECT 1 AS x FROM audit WHERE action = 'AI_MEMO_DRAFTED' AND entity_id = ?", String(id)));
});

test('a refusal surfaces as a clear error, not as a memo', async () => {
  ai.setClient({ beta: { messages: { create: async () => ({ model: 'claude-opus-5-5', stop_reason: 'refusal', content: [] }) } } });
  const officer = await login('officer@gulfhorizon.bank');
  const r = await call('POST', `/applications/${appId('APP-2026-00008')}/ai-memo`, officer);
  assert.equal(r.status, 422);
});

test('Copilot: tools are scoped to the signed-in company and read-only', async () => {
  let params;
  const results = {};
  ai.setClient({ beta: { messages: { toolRunner: (p) => { params = p; return { runUntilDone: async () => {
    const t = (n) => p.tools.find((x) => x.name === n);
    results.offers = JSON.parse(await t('get_financing_offers').run({}));
    results.apps = JSON.parse(await t('get_my_applications').run({}));
    results.foreign = JSON.parse(await t('get_application_detail').run({ ref: 'APP-2026-00005' })); // Nizwa's, not Al Wadi's
    results.own = JSON.parse(await t('get_application_detail').run({ ref: 'APP-2026-00002' }));
    return { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'You can borrow up to OMR 224,000 on a VAT line.' }] };
  } }; } } } });
  const sme = await login('khalid@alwadi.om');
  const r = await call('POST', '/sme/copilot', sme, { messages: [{ role: 'assistant', content: 'stray' }, { role: 'user', content: 'How much can I borrow?' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.reply, /224,000/);
  assert.deepEqual(r.body.toolsUsed.sort(), ['get_application_detail', 'get_financing_offers', 'get_my_applications']);
  assert.equal(params.messages[0].role, 'user', 'history starts with a user turn');
  assert.ok(params.max_iterations > 0);
  assert.ok(results.offers.length > 0);
  assert.ok(results.apps.every((a) => a.ref !== 'APP-2026-00005'));
  assert.match(results.foreign.error, /No application/);
  assert.equal(results.own.ref, 'APP-2026-00002');
  assert.equal(results.own.recommendation, undefined);
  const names = params.tools.map((t) => t.name);
  assert.ok(!names.some((n) => /submit|accept|withdraw|create|update|delete/.test(n)), 'no write tools');
  assert.equal((await call('POST', '/sme/copilot', await login('officer@gulfhorizon.bank'), { messages: [{ role: 'user', content: 'x' }] })).status, 403);
  assert.equal((await call('POST', '/sme/copilot', sme, { messages: [] })).status, 400);
});
