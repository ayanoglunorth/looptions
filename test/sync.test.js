const test = require('node:test');
const assert = require('node:assert');
require('../src/core/lang.js');
const DS = require('../src/core/sync.js');

test('mergeWords: keeps all words from both sides, merges progress and context', () => {
  const local = [
    { word: 'House', translation: 'ev', from: 'en', to: 'tr', context: '', at: 100, box: 2, due: 500 },
    { word: 'LocalOnly', translation: 'yerel', from: 'en', to: 'tr', context: 'c1', at: 200 },
  ];
  const remote = [
    { word: 'house', translation: 'ev', from: 'en', to: 'tr', context: 'My house', at: 90, box: 1, due: 300 },
    { word: 'RemoteOnly', translation: 'uzak', from: 'en', to: 'tr', context: 'c2', at: 150 },
  ];
  const out = DS.mergeWords(local, remote);
  assert.strictEqual(out.length, 3);
  assert.strictEqual(out[0].word, 'LocalOnly');
  assert.strictEqual(out[1].word, 'RemoteOnly');
  assert.strictEqual(out[2].box, 2);
  assert.strictEqual(out[2].context, 'My house');
});

test('mergeVocab: preserves both maps and prefers local on conflict', () => {
  assert.deepStrictEqual(
    DS.mergeVocab({ a: 'k', b: 'l' }, { b: 'k', c: 'k' }),
    { b: 'l', c: 'k', a: 'k' }
  );
});

test('mergeSyncPrefs: adopts remote on fresh browser, keeps local + merges sites otherwise', () => {
  const fresh = DS.mergeSyncPrefs(undefined, { primary: 'es', secondary: 'en', size: 120 }, false);
  assert.strictEqual(fresh.primary, 'es');
  assert.strictEqual(fresh.size, 120);

  const existing = DS.mergeSyncPrefs(
    { primary: 'de', secondary: 'tr', sites: { 'a.com': { ext: false } } },
    { primary: 'en', secondary: 'tr', sites: { 'b.com': { ext: true } } },
    true
  );
  assert.strictEqual(existing.primary, 'de');
  assert.deepStrictEqual(existing.sites, { 'b.com': { ext: true }, 'a.com': { ext: false } });

  // Untouched welcome defaults on a second device do not overwrite cloud customizations
  const defaultsOnly = DS.mergeSyncPrefs(
    { ...DS.DEFAULT_PREFS },
    { primary: 'es', secondary: 'tr', size: 125, style: 'cinema' },
    true
  );
  assert.strictEqual(defaultsOnly.primary, 'es');
  assert.strictEqual(defaultsOnly.size, 125);
  assert.strictEqual(defaultsOnly.style, 'cinema');

  // When remote is newer on an already-signed-in device, remote wins while preserving site map union
  const newerRemote = DS.mergeSyncPrefs(
    { primary: 'de', secondary: 'tr', size: 130, sites: { 'a.com': { ext: false } } },
    { primary: 'fr', secondary: 'tr', size: 100, sites: { 'b.com': { quiz: false } } },
    true,
    true
  );
  assert.strictEqual(newerRemote.primary, 'fr');
  assert.strictEqual(newerRemote.size, 100);
  assert.deepStrictEqual(newerRemote.sites, { 'a.com': { ext: false }, 'b.com': { quiz: false } });
});

test('mergeWords & mergeDeletedWords: propagates deletions across devices and allows re-adding later', () => {
  const local = [
    { word: 'Keep', from: 'en', to: 'tr', at: 100 },
    { word: 'RemovedOnRemote', from: 'en', to: 'tr', at: 120 },
    { word: 'ReAddedLocally', from: 'en', to: 'tr', at: 300 },
  ];
  const remote = [
    { word: 'RemovedLocally', from: 'en', to: 'tr', at: 110 },
  ];
  const del = DS.mergeDeletedWords(
    { 'removedlocally|en|tr': 200 },
    { 'removedonremote|en|tr': 250, 'readdedlocally|en|tr': 200 }
  );
  const words = DS.mergeWords(local, remote, del);
  assert.deepStrictEqual(words.map(w => w.word), ['ReAddedLocally', 'Keep']);

  const cleanedDel = DS.mergeDeletedWords(del, null, words);
  assert.strictEqual(cleanedDel['readdedlocally|en|tr'], undefined);
  assert.strictEqual(cleanedDel['removedonremote|en|tr'], 250);
  assert.strictEqual(cleanedDel['removedlocally|en|tr'], 200);
});

test('mergeWords: the newer review wins even when its box is lower', () => {
  const k = { word: 'x', from: 'en', to: 'tr', at: 100 };
  const wrong = { ...k, box: 1, rv: 2000, due: 3000 }; // answered wrong here, later
  const stale = { ...k, box: 3, rv: 1000, due: 9000 };
  assert.strictEqual(DS.mergeWords([wrong], [stale])[0].box, 1);
  assert.strictEqual(DS.mergeWords([stale], [wrong])[0].box, 1);
});

test('refreshed meanings: who is stale, what changes, and they survive a merge with an older copy', () => {
  const old = { word: 'miss', from: 'en', to: 'tr', translation: 'bayan', at: 100, box: 2, rv: 500 };
  const later = { ...old, word: 'new', at: 300 };
  assert.deepStrictEqual(DS.staleWords([old, later, { ...old, word: 'done', tv: 1 }], 200), [old]);
  const [next] = DS.withMeaning([old], DS.wordKey(old), 'özlemek');
  assert.deepStrictEqual(next, { ...old, translation: 'özlemek', was: 'bayan', tv: 1 });
  // the other device reviewed it later with the old meaning: progress from there, meaning from here
  const [merged] = DS.mergeWords([{ ...old, box: 3, rv: 900 }], [next]);
  assert.strictEqual(merged.box, 3);
  assert.strictEqual(merged.translation, 'özlemek');
  assert.strictEqual(merged.tv, 1);
});
