// Hub: per-tab track registry, subtitle/HLS request sniffing, CORS-free fetching, translation relay, optional cloud sync.
importScripts('core/parse.js', 'core/lang.js', 'core/hls.js', 'core/sync.js');

const SUB_RE = /\.(vtt|webvtt|srt)(?:[?#]|$)/i;
const key = tabId => 't' + tabId;
const textCache = new Map(); // url -> Promise<text>, avoids fetching a file twice (lang guess, then render)
const MAX_SUB_BYTES = 8e6; // a feature film's subtitles are well under 1 MB; anything bigger is not one
const MAX_HLS_SEGMENTS = 3000;
const seenPlaylists = new Set();
let chain = Promise.resolve(); // serializes read-modify-write on storage.session

async function getTab(tabId) {
  const k = key(tabId);
  return (await chrome.storage.session.get(k))[k] || { tracks: [], sel: {} };
}

function updateTab(tabId, fn) {
  return (chain = chain.then(async () => {
    const d = await getTab(tabId);
    if (fn(d) === false) return d; // no change, no broadcast
    await chrome.storage.session.set({ [key(tabId)]: d });
    chrome.tabs.sendMessage(tabId, { type: 'update', ...d }).catch(() => {});
    return d;
  }).catch(e => console.error(e)));
}

function addTracks(tabId, frameId, tracks) {
  return updateTab(tabId, d => {
    let changed = false;
    for (const t of tracks) {
      const i = d.tracks.findIndex(x => x.id === t.id);
      const cur = d.tracks[i];
      if (i < 0) d.tracks.push({ ...t, frameId });
      // a player/<track> source carries better lang/label info than a sniffed URL, so it replaces it
      else if (t.source !== 'network' && cur.source === 'network') d.tracks[i] = { ...t, frameId };
      else if (!cur.lang && t.lang) cur.lang = t.lang;
      else continue;
      changed = true;
    }
    return changed;
  });
}

const fileName = url => { try { return decodeURIComponent(url.split(/[?#]/)[0].split('/').pop()); } catch { return url; } };

chrome.webRequest.onCompleted.addListener(
  async ({ url, tabId, frameId, statusCode }) => {
    if (tabId < 0 || statusCode >= 400) return;
    if (SUB_RE.test(url)) {
      let lang = DS.normLang(url);
      if (!lang) lang = await fetchText(url).then(DS.guessLang, () => '');
      addTracks(tabId, frameId, [{ id: url, url, lang, label: fileName(url), source: 'network' }]);
    } else if (/\.m3u8(?:[?#]|$)/i.test(url) && !seenPlaylists.has(url)) {
      // Only master playlists list subtitle renditions; each playlist URL is checked once.
      seenPlaylists.add(url);
      if (seenPlaylists.size > 500) seenPlaylists.clear();
      const text = await fetch(url).then(r => r.text(), () => '');
      const subs = DS.parseMasterPlaylist(text, url);
      if (subs.length) {
        addTracks(tabId, frameId, subs.map(s => ({
          id: s.url, url: s.url, format: 'hls', source: 'hls',
          lang: DS.normLang(s.lang) || DS.normLang(s.label), label: s.label,
        })));
      }
    }
  },
  { urls: ['*://*/*.vtt*', '*://*/*.webvtt*', '*://*/*.srt*', '*://*/*.m3u8*'] }
);

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('pages/welcome.html') });
  refreshMeanings();
});

// One-time refresh of meanings saved before the server started using a language model. Each word is sent once (with its
// saved sentence); what the model did not answer is retried at the next browser start.
let refreshing = null;
function refreshMeanings() {
  return (refreshing ||= (async () => {
    let { refreshCutoff } = await chrome.storage.local.get('refreshCutoff');
    if (!refreshCutoff) await chrome.storage.local.set({ refreshCutoff: (refreshCutoff = Date.now()) });
    await syncNow().catch(() => {}); // first, so another device's words are here and a later merge cannot overwrite this run
    const { words = [] } = await chrome.storage.local.get('words');
    for (const w of DS.staleWords(words, refreshCutoff)) {
      const { text, ai } = await askServer(w.word, w.from, w.to, w.context);
      if (ai) await serial(async () => {
        const { words: now = [] } = await chrome.storage.local.get('words');
        await chrome.storage.local.set({ words: DS.withMeaning(now, DS.wordKey(w), text) });
      });
    }
  })().catch(() => {}).finally(() => { refreshing = null; })); // offline or over quota: next time
}

// Runs fn after everything queued before it; a failure reaches the caller but does not stall the queue.
function serial(fn) {
  const p = chain.then(fn);
  chain = p.catch(() => {});
  return p;
}

// Word book and quiz vocabulary are written here, not in content scripts: every frame and tab would otherwise race on the same array.
const addWord = w => serial(async () => {
  const { words = [] } = await chrome.storage.local.get('words');
  if (words.some(x => x.word.toLowerCase() === w.word.toLowerCase() && x.from === w.from && x.to === w.to)) return;
  words.unshift({ word: w.word, translation: w.translation, from: w.from, to: w.to, context: w.context, at: Date.now() });
  await chrome.storage.local.set({ words });
});
const addVocab = answers => serial(async () => {
  const { vocab = {} } = await chrome.storage.local.get('vocab');
  for (const a of answers) vocab[a.word] = a.known ? 'k' : 'l';
  await chrome.storage.local.set({ vocab });
});
const ok = p => p.then(() => ({ ok: true }), e => ({ error: String(e.message || e) }));

const forget = tabId => { chain = chain.then(() => chrome.storage.session.remove(key(tabId))); };
chrome.webRequest.onBeforeRequest.addListener(({ tabId }) => forget(tabId), { urls: ['<all_urls>'], types: ['main_frame'] });
chrome.tabs.onRemoved.addListener(forget);


function fetchText(url) {
  if (!textCache.has(url)) {
    if (textCache.size > 50) textCache.clear();
    // No page Referer/cookies here; content.js falls back to an in-page fetch when this fails.
    // The URL can come from a page (forged track), so: http(s) only, bounded time and size.
    textCache.set(url, (/^https?:\/\//i.test(url) ? fetch(url, { signal: AbortSignal.timeout(20000) }) : Promise.reject(new Error('bad url'))).then(async r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (+r.headers.get('content-length') > MAX_SUB_BYTES) throw new Error('too large');
      const buf = await r.arrayBuffer();
      if (buf.byteLength > MAX_SUB_BYTES) throw new Error('too large');
      return DS.decodeSubtitle(buf);
    }));
    textCache.get(url).catch(() => textCache.delete(url));
  }
  return textCache.get(url);
}

async function fetchHls(url) {
  const playlist = await fetchText(url);
  // shortcut: a live playlist only yields the segments listed right now; fine for VOD films and series.
  const segs = DS.parseMediaPlaylist(playlist, url).slice(0, MAX_HLS_SEGMENTS);
  const texts = new Array(segs.length);
  let next = 0;
  const worker = async () => { while (next < segs.length) { const i = next++; texts[i] = await fetchText(segs[i]).catch(() => ''); } };
  await Promise.all(Array.from({ length: 6 }, worker));
  segs.forEach(u => textCache.delete(u));
  return DS.cuesToVtt(DS.mergeHlsSegments(texts));
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tabId = msg.tabId ?? sender.tab?.id;
  const run = {
    hello: () => getTab(tabId).then(d => ({ ...d, frameId: sender.frameId })),
    add: () => addTracks(tabId, sender.frameId, msg.tracks),
    setSel: () => updateTab(tabId, d => { d.sel = msg.sel; }),
    // The shortcut is caught by whichever frame has focus; every frame hears it, so the one with the overlay toggles.
    toggle: () => chrome.tabs.sendMessage(tabId, { type: 'toggle' }).catch(() => {}),
    act: () => chrome.tabs.sendMessage(tabId, { type: 'act', act: msg.act }).catch(() => {}),
    reset: () => updateTab(tabId, d => { d.tracks = []; d.sel = {}; }),
    fetch: () => (msg.format === 'hls' ? fetchHls(msg.url) : fetchText(msg.url)).then(text => ({ text }), e => ({ error: String(e) })),
    addWord: () => ok(addWord(msg.w)),
    addVocab: () => ok(addVocab(msg.answers)),
    // A clicked word or a quiz word. Done here because host_permissions skip CORS.
    lookup: () => lookupWord(msg.word, msg.from, msg.to, msg.context).then(text => ({ text }), e => ({ error: String(e.message || e) })),
    authStart: () => startAuth().then(r => ({ ok: true, ...r }), e => ({ error: String(e.message || e) })),
    authPoll: () => pollAuth(msg.state, msg.tabId, msg.verifier).then(r => ({ ok: true, ...r }), e => ({ error: String(e.message || e) })),
    authSync: () => syncNow().then(r => ({ ok: true, ...r }), e => ({ error: String(e.message || e) })),
    authLogout: () => logoutAuth().then(() => ({ ok: true }), e => ({ error: String(e.message || e) })),
    authDelete: () => deleteAccount().then(() => ({ ok: true }), e => ({ error: String(e.message || e) })),
  }[msg.type];
  if (!run) return;
  run().then(reply);
  return true; // async reply
});

// Word translation goes to our Cloudflare Worker (worker/src/index.js), which holds the Microsoft Translator key.
// Only {text, from, to} and, for a clicked word, its subtitle line are sent: no page address, video name or user id.
const LOOKUP_URL = 'https://looptions-lookup.nadasmobile.workers.dev';

const lookupWord = (word, from, to, context) => askServer(word, from, to, context).then(r => r.text);

// { text, ai }: ai is true when the language model answered, false for the Microsoft fallback.
async function askServer(word, from, to, context) {
  let r;
  try {
    r = await fetch(LOOKUP_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: word, from, to, context: context || undefined }), signal: AbortSignal.timeout(8000),
    });
  } catch { throw new Error('Çeviri şu an kullanılamıyor'); }
  if (r.status === 404) throw new Error('Çeviri yok');
  if (!r.ok) throw new Error(r.status === 429 ? 'Bu ayki çeviri kotası doldu' : 'Çeviri şu an kullanılamıyor');
  const body = await r.json();
  const text = String(body.text || '').normalize('NFC').trim(); // decomposed Turkish letters (i + combining dot) show as stray marks
  if (!text) throw new Error('Çeviri yok');
  return { text, ai: body.ai === true };
}

// ---- Optional Google sign-in & cloud sync ----
let applyingRemote = false;
let syncTimer = null;
let lastAuthVerifier = '';
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const randomHex = (bytes = 32) => toHex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha256Hex = async s => toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

async function getAuth() {
  return (await chrome.storage.local.get('auth')).auth || null;
}

async function apiJson(path, method = 'GET', body, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(`${LOOKUP_URL}${path}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000),
  });
  if (r.status === 401) {
    await chrome.storage.local.remove('auth');
    throw new Error('Oturum süresi doldu, lütfen tekrar giriş yap');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok && r.status !== 202) {
    const err = new Error(data.error || `HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return { status: r.status, data };
}

async function initialMergeSync(token, email, alreadySigned = false) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const [{ data: remote }, localStore, syncStore] = await Promise.all([
      apiJson('/sync', 'GET', undefined, token),
      chrome.storage.local.get(['words', 'vocab', 'deletedWords', 'prefsDirty']),
      chrome.storage.sync.get('prefs'),
    ]);
    const remoteDeleted = remote.deletedWords || remote.vocab?.__deleted || {};
    const mergedDel = DS.mergeDeletedWords(localStore.deletedWords, remoteDeleted);
    const words = DS.mergeWords(localStore.words || [], remote.words || [], mergedDel);
    const deletedWords = DS.mergeDeletedWords(mergedDel, null, words);
    const vocab = DS.mergeVocab(localStore.vocab || {}, remote.vocab || {});
    // Local prefs not pushed yet (offline, failed push) win; otherwise another device's newer prefs are adopted.
    const preferRemote = alreadySigned && !localStore.prefsDirty;
    const prefs = DS.mergeSyncPrefs(syncStore.prefs, remote.prefs, !!syncStore.prefs, preferRemote);

    applyingRemote = true;
    try {
      await Promise.all([
        chrome.storage.local.set({ words, vocab, deletedWords }),
        chrome.storage.sync.set({ prefs }),
      ]);
      await new Promise(r => setTimeout(r, 50));
    } finally { applyingRemote = false; }

    try {
      const { data: pushed } = await apiJson('/sync', 'POST', {
        words,
        vocab: Object.keys(deletedWords).length ? { ...vocab, __deleted: deletedWords } : vocab,
        deletedWords,
        prefs,
        baseUpdatedAt: remote.updatedAt || 0,
      }, token);
      const auth = { token, email, syncedAt: pushed.updatedAt || Date.now() };
      await chrome.storage.local.set({ auth, prefsDirty: false });
      return { email, syncedAt: auth.syncedAt };
    } catch (e) {
      if ((e.status === 409 || e.message === 'conflict') && attempt === 0) continue;
      throw e;
    }
  }
}

async function startAuth() {
  const verifier = randomHex(32);
  const state = await sha256Hex(verifier);
  lastAuthVerifier = verifier;
  const tab = await chrome.tabs.create({ url: `${LOOKUP_URL}/auth/google?state=${state}` });
  return { state, verifier, tabId: tab.id, code: DS.authCode(state) };
}

async function pollAuth(state, tabId, verifier) {
  const v = verifier || lastAuthVerifier;
  const qs = `state=${encodeURIComponent(state)}${v ? `&verifier=${encodeURIComponent(v)}` : ''}`;
  let res;
  try {
    res = await apiJson(`/auth/poll?${qs}`, 'GET');
  } catch (e) {
    if (e.message === 'expired') return { expired: true };
    throw e;
  }
  if (res.status === 202 || res.data.pending) return { pending: true };
  if (!res.data.token || !res.data.email) throw new Error('Giriş isteğinin süresi doldu');
  lastAuthVerifier = '';
  // The server hands the token over once: keep it before the first sync, so a failed sync can be retried with "Sync now".
  await chrome.storage.local.set({ auth: { token: res.data.token, email: res.data.email, syncedAt: 0 } });
  const synced = await initialMergeSync(res.data.token, res.data.email, false);
  refreshMeanings();
  if (tabId != null) chrome.tabs.remove(tabId).catch(() => {});
  return { done: true, ...synced };
}

async function syncNow() {
  const auth = await getAuth();
  if (!auth?.token) return { skipped: true };
  return initialMergeSync(auth.token, auth.email, true);
}

async function pushSync() {
  const auth = await getAuth();
  if (!auth?.token) return { skipped: true };
  const [localStore, syncStore] = await Promise.all([
    chrome.storage.local.get(['words', 'vocab', 'deletedWords']),
    chrome.storage.sync.get('prefs'),
  ]);
  const vocab = localStore.vocab || {};
  const deletedWords = DS.mergeDeletedWords(localStore.deletedWords, null, localStore.words || []);
  try {
    const { data } = await apiJson('/sync', 'POST', {
      words: localStore.words || [],
      vocab: Object.keys(deletedWords).length ? { ...vocab, __deleted: deletedWords } : vocab,
      deletedWords,
      prefs: syncStore.prefs || DS.DEFAULT_PREFS,
      baseUpdatedAt: auth.syncedAt || 0,
    }, auth.token);
    const next = { ...auth, syncedAt: data.updatedAt || Date.now() };
    await chrome.storage.local.set({ auth: next, prefsDirty: false });
    return { email: next.email, syncedAt: next.syncedAt };
  } catch (e) {
    if (e.status === 409 || e.message === 'conflict') return initialMergeSync(auth.token, auth.email, true);
    throw e;
  }
}

function schedulePush() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { pushSync().catch(() => {}); }, 1500);
}

const recordWordChanges = (oldList, newList) => serial(async () => {
  const auth = await getAuth();
  if (!auth?.token) return;
  const { deletedWords = {} } = await chrome.storage.local.get('deletedWords');
  const nextKeys = new Set(newList.map(DS.wordKey));
  const now = Date.now();
  let changed = false;
  for (const w of oldList) {
    const k = DS.wordKey(w);
    if (w?.word && !nextKeys.has(k)) { deletedWords[k] = Math.max(now, (w.at || 0) + 1); changed = true; }
  }
  for (const w of newList) {
    const k = DS.wordKey(w);
    if (deletedWords[k] && (w.at || 0) > deletedWords[k]) { delete deletedWords[k]; changed = true; }
  }
  if (changed) await chrome.storage.local.set({ deletedWords: DS.mergeDeletedWords(deletedWords, null, newList) });
});

async function logoutAuth() {
  const auth = await getAuth();
  if (auth?.token) await apiJson('/auth/logout', 'POST', {}, auth.token).catch(() => {});
  await chrome.storage.local.remove(['auth', 'deletedWords']);
}

async function deleteAccount() {
  const auth = await getAuth();
  if (!auth?.token) return;
  await apiJson('/account', 'DELETE', undefined, auth.token);
  await chrome.storage.local.remove(['auth', 'deletedWords']);
}

chrome.storage.onChanged.addListener((ch, area) => {
  if (applyingRemote) return;
  if (area === 'local' && ch.words) {
    recordWordChanges(ch.words.oldValue || [], ch.words.newValue || []).then(schedulePush);
    return;
  }
  if (area === 'local' && ch.vocab) schedulePush();
  if (area === 'sync' && ch.prefs) {
    chrome.storage.local.set({ prefsDirty: true }).catch(() => {});
    schedulePush();
  }
});

chrome.runtime.onStartup.addListener(async () => {
  refreshMeanings(); // syncs first when signed in
});
