const test = require('node:test');
const assert = require('node:assert');

// Minimal in-memory stand-in for D1 covering translations, usage, auth and sync tables.
function fakeDb() {
  const cache = new Map(), usage = new Map();
  const users = new Map(), sessions = new Map(), authStates = new Map(), userData = new Map();
  const stmt = sql => ({ bind: (...a) => ({
    first: async () => {
      if (sql.includes('FROM translations')) return cache.has(a.join('|')) ? { result: cache.get(a.join('|')) } : null;
      if (sql.includes('FROM auth_states')) return authStates.get(a[0]) || null;
      if (sql.includes('FROM sessions')) {
        const s = sessions.get(a[0]);
        if (!s) return null;
        const u = users.get(s.user_id);
        return u ? { user_id: s.user_id, expires_at: s.expires_at, email: u.email } : null;
      }
      if (sql.includes('FROM user_data')) return userData.get(a[0]) || null;
      return null;
    },
    run: async () => {
      if (sql.startsWith('INSERT OR REPLACE INTO translations')) cache.set(a.slice(0, 3).join('|'), a[3]);
      else if (sql.startsWith('INSERT INTO auth_states')) { const r = authStates.get(a[0]); if (!r) authStates.set(a[0], { state: a[0], token: null, email: null, expires_at: a[1] }); else if (!r.token) r.expires_at = a[1]; }
      else if (sql.startsWith('DELETE FROM auth_states WHERE state')) authStates.delete(a[0]);
      else if (sql.startsWith('DELETE FROM auth_states WHERE expires_at')) { for (const [k, v] of authStates) if (v.expires_at <= a[0]) authStates.delete(k); }
      else if (sql.startsWith('DELETE FROM auth_states WHERE email')) { for (const [k, v] of authStates) if (v.email === a[0]) authStates.delete(k); }
      else if (sql.startsWith('DELETE FROM sessions WHERE token_hash')) sessions.delete(a[0]);
      else if (sql.startsWith('DELETE FROM sessions WHERE expires_at')) { for (const [k, v] of sessions) if (v.expires_at <= a[0]) sessions.delete(k); }
      else if (sql.startsWith('INSERT INTO user_data')) {
        const cur = userData.get(a[0]);
        if (cur && a[5] != null && cur.updated_at > a[5]) return { meta: { changes: 0 } };
        userData.set(a[0], { user_id: a[0], words_json: a[1], vocab_json: a[2], prefs_json: a[3], updated_at: a[4] });
        return { meta: { changes: 1 } };
      }
    },
    _exec: () => {
      if (sql.includes('INTO usage')) { usage.set(a[0], (usage.get(a[0]) || 0) + (a[1] ?? 1)); return { results: [{ chars: usage.get(a[0]) }] }; }
      if (sql.startsWith('INSERT INTO users')) users.set(a[0], { id: a[0], email: a[1], created_at: a[2] });
      else if (sql.startsWith('INSERT INTO sessions')) sessions.set(a[0], { token_hash: a[0], user_id: a[1], expires_at: a[2] });
      else if (sql.startsWith('UPDATE auth_states')) { const r = authStates.get(a[0]) || {}; authStates.set(a[0], { ...r, token: a[1], email: a[2], expires_at: a[3] }); }
      else if (sql.startsWith('DELETE FROM user_data')) userData.delete(a[0]);
      else if (sql.startsWith('DELETE FROM sessions WHERE user_id')) { for (const [k, v] of sessions) if (v.user_id === a[0]) sessions.delete(k); }
      else if (sql.startsWith('DELETE FROM users')) users.delete(a[0]);
      return { results: [] };
    },
  }) });
  return { usage, users, sessions, authStates, userData, prepare: stmt, batch: async list => list.map(s => s._exec()) };
}
const req = async (env, path, method = 'POST', body, headers = {}) => {
  const { default: worker } = await import('../worker/src/index.js');
  const r = await worker.fetch(new Request('https://x.test' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }), env);
  return { status: r.status, headers: r.headers, json: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() };
};
const call = (env, body, headers = {}) => req(env, '/', 'POST', body, headers);

const crypto = require('node:crypto');
const DS = require('../src/core/sync.js');
const sha = v => crypto.createHash('sha256').update(v).digest('hex');
// Starts a sign-in the way the extension does and returns { state, verifier }.
const newLogin = () => { const verifier = crypto.randomBytes(32).toString('hex'); return { verifier, state: sha(verifier) }; };
const confirm = (env, state, code, headers = {}) => worker().then(w => w.fetch(new Request('https://x.test/auth/confirm', {
  method: 'POST', headers: { Origin: 'https://x.test', 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ state, code }),
}), env));
const cookieOf = res => (res.headers.get('set-cookie') || '').split(';')[0];
const callback = async (env, state, cookie) => (await worker()).fetch(new Request(`https://x.test/auth/callback?code=abc&state=${state}`, { headers: cookie ? { Cookie: cookie } : {} }), env);
const worker = async () => (await import('../worker/src/index.js')).default;
const msFetch = reply => { let n = 0; globalThis.fetch = async () => { n++; return new Response(JSON.stringify(reply)); }; return () => n; };

test('worker: translates, caches, and charges only on a miss', async () => {
  const env = { DB: fakeDb(), MS_TRANSLATOR_KEY: 'k', MS_TRANSLATOR_REGION: 'r' };
  const calls = msFetch([{ translations: [{ normalizedTarget: 'ev' }] }]);
  assert.deepStrictEqual((await call(env, { text: 'House', from: 'en', to: 'tr' })).json, { text: 'ev' });
  assert.deepStrictEqual((await call(env, { text: 'house', from: 'en', to: 'tr' })).json, { text: 'ev' });
  assert.strictEqual(calls(), 1);
  assert.strictEqual([...env.DB.usage.values()][0], 5);
});

test('worker: rejects bad input and foreign origins, stops at the daily cap', async () => {
  const env = { DB: fakeDb(), MS_TRANSLATOR_KEY: 'k', MS_TRANSLATOR_REGION: 'r' };
  msFetch([{ translations: [{ normalizedTarget: 'ev' }] }]);
  assert.strictEqual((await call(env, { text: 'x', from: 'en', to: 'en' })).status, 400);
  assert.strictEqual((await call(env, { text: 'x', from: 'en', to: 'xx' })).status, 400);
  assert.strictEqual((await call(env, { text: 'x', from: 'en', to: 'tr' }, { Origin: 'https://evil.test' })).status, 403);
  env.DB.usage.set('d:' + new Date().toISOString().slice(0, 10), 100_000);
  assert.strictEqual((await call(env, { text: 'word', from: 'en', to: 'tr' })).status, 429);
});

const azureEnv = ai => ({ DB: fakeDb(), MS_TRANSLATOR_KEY: 'k', MS_TRANSLATOR_REGION: 'r', AI: ai });
const fakeAi = answer => { const seen = []; return { seen, run: async (model, input) => { seen.push(input); return { choices: [{ message: { content: answer } }] }; } }; };
const line = 'We are taking a break.';

test('worker: a subtitle line gets the meaning from the model, cached per line', async () => {
  const ai = fakeAi('ara'), env = azureEnv(ai);
  const calls = msFetch([{ translations: [{ normalizedTarget: 'kırmak' }] }]);
  const ask = context => call(env, { text: 'break', from: 'en', to: 'tr', context });
  assert.deepStrictEqual((await ask(line)).json, { text: 'ara', ai: true });
  assert.deepStrictEqual((await ask(line)).json, { text: 'ara', ai: true });
  assert.strictEqual(ai.seen.length, 1);
  assert.ok(ai.seen[0].messages[1].content.includes(line));
  await ask('Do not break it.');
  assert.strictEqual(ai.seen.length, 2);
  assert.strictEqual(calls(), 0); // Azure never called
});

test('worker: falls back to Azure without a usable model answer', async () => {
  const bad = [
    { run: async () => { throw new Error('out of neurons'); } },
    fakeAi('��zmek'), fakeAi(''), fakeAi('x'.repeat(81)), fakeAi('bir\niki'),
  ];
  for (const ai of bad) {
    msFetch([{ translations: [{ normalizedTarget: 'kırmak' }] }]);
    assert.deepStrictEqual((await call(azureEnv(ai), { text: 'break', from: 'en', to: 'tr', context: line })).json, { text: 'kırmak' });
  }
  const ai = fakeAi('ara'), env = azureEnv(ai);
  msFetch([{ translations: [{ normalizedTarget: 'kırmak' }] }]);
  env.DB.usage.set('ai:' + new Date().toISOString().slice(0, 10), 6000);
  assert.deepStrictEqual((await call(env, { text: 'break', from: 'en', to: 'tr', context: line })).json, { text: 'kırmak' });
  assert.strictEqual(ai.seen.length, 0);
});

test('worker: without a usable line the model gives common meanings', async () => {
  const ai = fakeAi('kırmak, ara'), env = azureEnv(ai);
  for (const context of [undefined, 42, 'no such word here']) {
    assert.deepStrictEqual((await call(env, { text: 'break', from: 'en', to: 'tr', context })).json, { text: 'kırmak, ara', ai: true });
  }
  assert.strictEqual(ai.seen.length, 1);
  assert.strictEqual(ai.seen[0].messages[1].content, 'Word: break');
});

test('worker: a hanging model call is asked again', async () => {
  let n = 0;
  const env = azureEnv({ run: () => (n++ ? Promise.resolve({ response: 'ara' }) : new Promise(() => {})) });
  msFetch([{ translations: [{ normalizedTarget: 'kırmak' }] }]);
  assert.deepStrictEqual((await call(env, { text: 'break', from: 'en', to: 'tr', context: line })).json, { text: 'ara', ai: true });
  assert.strictEqual(n, 2);
});

test('worker: sign-in needs the extension code, PKCE verifier, and round-trips sync and account deletion', async () => {
  const env = { DB: fakeDb(), GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' };
  const { state, verifier } = newLogin();
  const code = DS.authCode(state);

  // The sign-in page shows a form, not a redirect, and ships hardening headers.
  const page = await req(env, `/auth/google?state=${state}`, 'GET');
  assert.strictEqual(page.status, 200);
  assert.ok(page.json.includes('action="/auth/confirm"') && page.json.includes(state));
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.strictEqual(page.headers.get('referrer-policy'), 'same-origin');
  assert.strictEqual((await req(env, '/auth/google?state=0123456789abcdef', 'GET')).status, 400);

  // Wrong code, foreign origin: nothing is stored and Google is never reached.
  assert.strictEqual((await confirm(env, state, code === '0000' ? '1111' : '0000')).status, 403);
  assert.strictEqual((await confirm(env, state, code, { Origin: 'https://evil.test' })).status, 403);
  assert.strictEqual(env.DB.authStates.size, 0);

  const ok = await confirm(env, state, code);
  assert.strictEqual(ok.status, 303);
  assert.ok(ok.headers.get('location').startsWith('https://accounts.google.com/o/oauth2/v2/auth?'));
  assert.strictEqual((await req(env, `/auth/poll?state=${state}`, 'GET')).status, 202);
  const cookie = cookieOf(ok);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);

  // Unverified email is rejected, a verified one passes.
  globalThis.fetch = async url => new Response(JSON.stringify(
    String(url).includes('oauth2.googleapis.com/token') ? { access_token: 'gtok' } : { sub: 'u1', email: 'a@b.test', email_verified: false }
  ));
  assert.strictEqual((await callback(env, state, cookie)).status, 401);
  globalThis.fetch = async url => new Response(JSON.stringify(
    String(url).includes('oauth2.googleapis.com/token') ? { access_token: 'gtok' } : { sub: 'u1', email: 'a@b.test', email_verified: true }
  ));
  // A link copied to another browser (no cookie, or someone else's) cannot finish the sign-in.
  assert.strictEqual((await callback(env, state)).status, 403);
  assert.strictEqual((await callback(env, state, cookie.replace(/=./, '=0'))).status, 403);
  assert.strictEqual(env.DB.sessions.size, 0);
  assert.strictEqual((await callback(env, state, cookie)).status, 200);
  // Confirming again after the session was issued must not erase it.
  await confirm(env, state, code);
  assert.ok(env.DB.authStates.get(state).token);

  // Without the verifier (or with another one) the session is not handed over and the state survives.
  assert.strictEqual((await req(env, `/auth/poll?state=${state}`, 'GET')).status, 403);
  assert.strictEqual((await req(env, `/auth/poll?state=${state}&verifier=${'b'.repeat(64)}`, 'GET')).status, 403);
  const authRes = await req(env, `/auth/poll?state=${state}&verifier=${verifier}`, 'GET');
  assert.strictEqual(authRes.status, 200);
  assert.strictEqual(authRes.json.email, 'a@b.test');
  assert.strictEqual((await req(env, `/auth/poll?state=${state}&verifier=${verifier}`, 'GET')).status, 404);
  const authHdr = { Authorization: `Bearer ${authRes.json.token}` };

  assert.strictEqual((await req(env, '/sync', 'GET')).status, 401);
  assert.strictEqual((await req(env, '/sync', 'POST', { words: [{ word: 'hello' }], vocab: { hello: 'k' }, prefs: { size: 110 } }, authHdr)).json.ok, true);
  const pulled = await req(env, '/sync', 'GET', undefined, authHdr);
  assert.strictEqual(pulled.json.words[0].word, 'hello');
  assert.strictEqual(pulled.json.vocab.hello, 'k');
  assert.strictEqual(pulled.json.prefs.size, 110);

  assert.strictEqual((await req(env, '/account', 'DELETE', undefined, authHdr)).status, 200);
  assert.strictEqual((await req(env, '/sync', 'GET', undefined, authHdr)).status, 401);
});

test('worker: code formula matches the extension, confirm is rate limited per IP in D1', async () => {
  const env = { DB: fakeDb(), GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' };
  const { state } = newLogin();
  assert.match(DS.authCode(state), /^\d{4}$/);
  assert.strictEqual(DS.authCode('ffffffff' + '0'.repeat(56)), String(0xffffffff % 10000).padStart(4, '0'));
  const ip = { 'CF-Connecting-IP': '203.0.113.9' };
  for (let i = 0; i < 10; i++) assert.strictEqual((await confirm(env, state, '0000x', ip)).status, 403);
  assert.strictEqual((await confirm(env, state, DS.authCode(state), ip)).status, 429);
  assert.ok([...env.DB.usage.keys()].every(k => !k.includes('203.0.113.9'))); // only a hash of the address is stored
});

test('worker: sync conflicts, tombstones, corrupt rows, expired sessions', async () => {
  const env = { DB: fakeDb(), GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' };
  const { state, verifier } = newLogin();
  const cookie = cookieOf(await confirm(env, state, DS.authCode(state)));
  env.DB.sessions.set('dead', { token_hash: 'dead', user_id: 'u0', expires_at: Date.now() - 1000 });
  globalThis.fetch = async url => new Response(JSON.stringify(
    String(url).includes('oauth2.googleapis.com/token') ? { access_token: 'gtok' } : { sub: 'u1', email: 'a@b.test', email_verified: true }
  ));
  await callback(env, state, cookie);
  const authRes = await req(env, `/auth/poll?state=${state}&verifier=${verifier}`, 'GET');
  const authHdr = { Authorization: `Bearer ${authRes.json.token}` };

  // A new sign-in start prunes expired sessions.
  const again = newLogin();
  await confirm(env, again.state, DS.authCode(again.state));
  assert.strictEqual(env.DB.sessions.has('dead'), false);

  const firstPush = await req(env, '/sync', 'POST', {
    words: [{ word: 'keep', at: 200 }, 'ignored-non-object'],
    vocab: { keep: 'k' },
    deletedWords: { 'gone|en|tr': 150 },
    prefs: { size: 120 },
    baseUpdatedAt: 0,
  }, authHdr);
  assert.strictEqual(firstPush.status, 200);
  const stalePush = await req(env, '/sync', 'POST', { words: [{ word: 'other', at: 210 }], baseUpdatedAt: firstPush.json.updatedAt - 1 }, authHdr);
  assert.strictEqual(stalePush.status, 409);

  const pulled = await req(env, '/sync', 'GET', undefined, authHdr);
  assert.strictEqual(pulled.json.words.length, 1);
  assert.strictEqual(pulled.json.words[0].word, 'keep');
  assert.strictEqual(pulled.json.vocab.__deleted, undefined);
  assert.deepStrictEqual(pulled.json.deletedWords, { 'gone|en|tr': 150 });

  env.DB.userData.set('u1', { user_id: 'u1', words_json: '{bad', vocab_json: '{bad', prefs_json: '{bad', updated_at: 5 });
  const recovered = await req(env, '/sync', 'GET', undefined, authHdr);
  assert.strictEqual(recovered.status, 200);
  assert.deepStrictEqual(recovered.json.words, []);
});
