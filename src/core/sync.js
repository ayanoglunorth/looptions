// Pure merge helpers for optional cloud sync (shared by background.js and Node tests).
(function () {
  const DS = (globalThis.DS = globalThis.DS || {});

  const wordKey = w => `${String(w?.word || '').trim().toLowerCase()}|${w?.from || ''}|${w?.to || ''}`;

  // Union-merge two word lists without losing local or remote entries or practice progress,
  // while respecting deletion tombstones ({ [wordKey]: deletedAtMs }) unless a word was re-added later.
  function mergeWords(local, remote, deleted) {
    const map = new Map();
    const put = (w, prefer) => {
      if (!w || !w.word) return;
      const k = wordKey(w);
      if ((deleted?.[k] || 0) >= (w.at || 0)) return;
      const prev = map.get(k);
      if (!prev) { map.set(k, { ...w }); return; }
      const boxA = prev.box || 0, boxB = w.box || 0;
      const dueA = prev.due || 0, dueB = w.due || 0;
      // The newer review wins, so a wrong answer (box back to 1) is not undone by an older copy with a higher box.
      const rvA = prev.rv || 0, rvB = w.rv || 0;
      const pickNew = rvA !== rvB ? rvB > rvA : boxB > boxA || (boxB === boxA && (dueB > dueA || (dueB === dueA && (prefer || (w.at || 0) > (prev.at || 0)))));
      const base = pickNew ? w : prev;
      const other = pickNew ? prev : w;
      map.set(k, {
        ...base,
        context: base.context || other.context || '',
        translation: base.translation || other.translation || '',
        // A refreshed meaning (higher tv) wins whichever copy was reviewed last.
        ...((other.tv || 0) > (base.tv || 0) && other.translation ? { translation: other.translation, tv: other.tv, was: other.was } : {}),
        at: Math.max(prev.at || 0, w.at || 0) || base.at || Date.now(),
      });
    };
    for (const w of remote || []) put(w, false);
    for (const w of local || []) put(w, true);
    return [...map.values()].sort((a, b) => (b.at || 0) - (a.at || 0));
  }

  // Words saved before `cutoff` whose meaning has not been refreshed yet (see refreshMeanings in background.js).
  const staleWords = (words, cutoff) => (words || []).filter(w => w?.word && !w.tv && (w.at || 0) < cutoff);
  // The old meaning stays in `was`, so a bad refresh can be undone.
  const withMeaning = (words, key, text) => words.map(w => (wordKey(w) === key && !w.tv ? { ...w, translation: text, was: w.translation, tv: 1 } : w));

  // Merge deletion tombstones ({ [wordKey]: deletedAtMs }), dropping entries superseded by re-added words and capping size.
  function mergeDeletedWords(localDel, remoteDel, liveWords, maxEntries = 5000) {
    const out = {};
    for (const src of [remoteDel, localDel]) {
      if (!src || typeof src !== 'object') continue;
      for (const [k, ts] of Object.entries(src)) {
        if (k && typeof ts === 'number' && Number.isFinite(ts) && ts > (out[k] || 0)) out[k] = ts;
      }
    }
    for (const w of liveWords || []) {
      const k = wordKey(w);
      if (out[k] && (w.at || 0) > out[k]) delete out[k];
    }
    const keys = Object.keys(out);
    if (keys.length <= maxEntries) return out;
    return Object.fromEntries(keys.sort((a, b) => out[b] - out[a]).slice(0, maxEntries).map(k => [k, out[k]]));
  }

  // Merge quiz vocabulary maps ({ [word]: 'k' | 'l' }); local answers take precedence on conflict.
  function mergeVocab(local, remote) {
    const out = { ...(remote || {}), ...(local || {}) };
    delete out.__deleted;
    return out;
  }

  // Merge preferences: adopt remote when local has none or remote is newer (`preferRemote`);
  // otherwise keep non-default local customizations while still inheriting remote customizations over untouched defaults.
  function mergeSyncPrefs(local, remote, hasLocal, preferRemote = false) {
    const base = DS.mergePrefs ? DS.mergePrefs : x => ({ ...(x || {}) });
    if (!remote) return base(local);
    if (!hasLocal) return base(remote);
    const l = base(local), r = base(remote);
    if (preferRemote) return base({ ...l, ...r, sites: { ...(l.sites || {}), ...(r.sites || {}) } });
    const defs = DS.DEFAULT_PREFS || {};
    const merged = { ...r };
    for (const [k, v] of Object.entries(local || {})) {
      if (k === 'sites' || v === undefined) continue;
      if (v !== defs[k] || remote[k] === undefined || remote[k] === defs[k]) merged[k] = v;
    }
    merged.sites = { ...(r.sites || {}), ...(l.sites || {}) };
    return base(merged);
  }

  // Four digits the extension shows while signing in; the worker's sign-in page asks for them (same formula as authCode in worker/src/index.js).
  DS.authCode = state => String(parseInt(String(state).slice(0, 8), 16) % 10000).padStart(4, '0');

  DS.wordKey = wordKey;
  DS.mergeWords = mergeWords;
  DS.staleWords = staleWords;
  DS.withMeaning = withMeaning;
  DS.mergeDeletedWords = mergeDeletedWords;
  DS.mergeVocab = mergeVocab;
  DS.mergeSyncPrefs = mergeSyncPrefs;

  if (typeof module !== 'undefined' && module.exports) module.exports = DS;
})();
