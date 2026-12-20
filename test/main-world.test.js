const test = require('node:test');
const assert = require('node:assert');
const MW = require('../src/inject/main-world.js');

test('extractNetflixTracks prefers WebVTT, skips none/forced tracks', () => {
  const manifest = { result: { movieId: 7, timedtexttracks: [
    { isNoneTrack: true, language: 'xx' },
    { language: 'en', languageDescription: 'English', rawTrackType: 'subtitles', new_track_id: 'T1',
      ttDownloadables: { 'webvtt-lssdh-ios8': { urls: [{ url: 'https://nf/en.vtt' }] }, 'imsc1.1': { urls: [{ url: 'https://nf/en.xml' }] } } },
    { language: 'tr', languageDescription: 'Türkçe', rawTrackType: 'subtitles', new_track_id: 'T2',
      ttDownloadables: { 'imsc1.1': { downloadUrls: { a: 'https://nf/tr.xml' } } } },
    { language: 'tr', languageDescription: 'Türkçe', isForcedNarrative: true, ttDownloadables: {} },
  ] } };
  assert.deepStrictEqual(MW.extractNetflixTracks(manifest), { movieId: 7, tracks: [
    { id: 'nf:T1', url: 'https://nf/en.vtt', lang: 'en', label: 'English', source: 'netflix' },
    { id: 'nf:T2', url: 'https://nf/tr.xml', lang: 'tr', label: 'Türkçe', source: 'netflix' },
  ] });
  assert.strictEqual(MW.extractNetflixTracks({ foo: 1 }), null);
});

test('buildYouTubeTracks reuses the intercepted URL (keeps pot) for every track and adds tlang ones', () => {
  const intercepted = 'https://www.youtube.com/api/timedtext?v=abc&lang=en&kind=asr&pot=TOKEN&fmt=srv3';
  const list = [
    { languageCode: 'en', kind: 'asr', name: { simpleText: 'English (auto-generated)' } },
    { languageCode: 'de', name: { runs: [{ text: 'German' }] } },
  ];
  const out = MW.buildYouTubeTracks(intercepted, list, ['tr', 'de']);
  assert.deepStrictEqual(out.map(t => [t.id, t.lang, t.label]), [
    ['yt:en:asr', 'en', 'English (auto-generated)'],
    ['yt:de', 'de', 'German'],
    ['yt:tl:tr', 'tr', 'YouTube çevirisi'],
  ]);
  const de = new URL(out[1].url).searchParams;
  assert.strictEqual(de.get('lang'), 'de');
  assert.strictEqual(de.get('kind'), null);
  assert.strictEqual(de.get('pot'), 'TOKEN');
  assert.strictEqual(de.get('fmt'), 'json3');
  const tl = new URL(out[2].url).searchParams;
  assert.strictEqual(tl.get('lang'), 'de'); // a human track is a better translation source than asr
  assert.strictEqual(tl.get('tlang'), 'tr');
  assert.ok(out.every(t => t.fetchIn === 'page' && t.source === 'youtube'));
});

test('parsePlayerjsSubtitle reads "[Label]url" lists', () => {
  assert.deepStrictEqual(MW.parsePlayerjsSubtitle('[Türkçe]https://s/tr.srt,[English]/en.vtt', 'https://site.example/p/1'), [
    { url: 'https://s/tr.srt', label: 'Türkçe' },
    { url: 'https://site.example/en.vtt', label: 'English' },
  ]);
  assert.deepStrictEqual(MW.parsePlayerjsSubtitle('https://s/only.vtt', 'https://x/'), [{ url: 'https://s/only.vtt', label: '' }]);
  assert.deepStrictEqual(MW.parsePlayerjsSubtitle(undefined, 'https://x/'), []);
});

test('looksLikeSubtitle checks body signatures', () => {
  assert.ok(MW.looksLikeSubtitle('WEBVTT\n\n00:01.000 --> 00:02.000\nx'));
  assert.ok(MW.looksLikeSubtitle('﻿1\r\n00:00:01,000 --> 00:00:02,000\r\nx'));
  assert.ok(!MW.looksLikeSubtitle('{"a":1}'));
});

test('primeYouTube does nothing when disabled, and restores captions only when it turned them on', () => {
  const makePlayer = (activeTrack = {}) => {
    const calls = [];
    return {
      calls,
      getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en' }] } } }),
      getOption: () => activeTrack,
      loadModule: mod => calls.push(['loadModule', mod]),
      setOption: (mod, key, val) => calls.push(['setOption', mod, key, val]),
    };
  };

  // Disabled: never touches player captions.
  const plOff = makePlayer();
  const stOff = { enabled: false, url: null, forced: false };
  assert.strictEqual(MW.primeYouTube(plOff, stOff), false);
  assert.deepStrictEqual(plOff.calls, []);
  assert.strictEqual(stOff.forced, false);

  // Enabled with captions off: primes captions, marks forced, and restore turns them back off once.
  const pl = makePlayer({});
  const st = { enabled: true, url: null, forced: false };
  assert.strictEqual(MW.primeYouTube(pl, st), true);
  assert.strictEqual(st.forced, true);
  assert.deepStrictEqual(pl.calls, [['loadModule', 'captions'], ['setOption', 'captions', 'track', { languageCode: 'en' }]]);
  assert.strictEqual(MW.restoreYouTube(pl, st), true);
  assert.strictEqual(st.forced, false);
  assert.deepStrictEqual(pl.calls.at(-1), ['setOption', 'captions', 'track', {}]);
  assert.strictEqual(MW.restoreYouTube(pl, st), false);

  // Enabled with captions already on (last try): sets ours, restore puts the viewer's track back.
  const plAlready = makePlayer({ languageCode: 'en' });
  const stAlready = { enabled: true, url: null, forced: false, late: true };
  assert.strictEqual(MW.primeYouTube(plAlready, stAlready), true);
  assert.strictEqual(stAlready.forced, true);
  assert.strictEqual(MW.restoreYouTube(plAlready, stAlready), true);
  assert.deepStrictEqual(plAlready.calls.at(-1), ['setOption', 'captions', 'track', { languageCode: 'en' }]);
});

test('buildYouTubeTracks isolates per-track variant/name params and handles auto-dubbed (timing-optimized) tracks', () => {
  // Mirrors u3k7NdRqr5c: player first intercepted de auto-dub (variant=timing-optimized), while en is original ASR without variant.
  const intercepted = 'https://www.youtube.com/api/timedtext?v=u3k7NdRqr5c&caps=asr&pot=TOK&vss_id=a.de&kind=asr&lang=de&variant=timing-optimized&fmt=srv3';
  const list = [
    { languageCode: 'de', kind: 'asr', name: { simpleText: 'Almanca (otomatik)' },
      baseUrl: 'https://www.youtube.com/api/timedtext?v=u3k7NdRqr5c&kind=asr&lang=de&variant=timing-optimized' },
    { languageCode: 'en', kind: 'asr', name: { simpleText: 'İngilizce (otomatik)' },
      baseUrl: 'https://www.youtube.com/api/timedtext?v=u3k7NdRqr5c&kind=asr&lang=en' },
  ];
  const out = MW.buildYouTubeTracks(intercepted, list, ['en', 'tr']);
  assert.deepStrictEqual(out.map(t => t.id), ['yt:de:asr:timing-optimized', 'yt:en:asr', 'yt:tl:tr']);

  const de = new URL(out[0].url).searchParams;
  assert.strictEqual(de.get('lang'), 'de');
  assert.strictEqual(de.get('variant'), 'timing-optimized');
  assert.strictEqual(de.get('vss_id'), null);

  const en = new URL(out[1].url).searchParams;
  assert.strictEqual(en.get('lang'), 'en');
  assert.strictEqual(en.get('kind'), 'asr');
  assert.strictEqual(en.get('variant'), null); // must NOT inherit timing-optimized from intercepted de
  assert.strictEqual(en.get('pot'), 'TOK');
  assert.strictEqual(en.get('fmt'), 'json3');

  const tl = new URL(out[2].url).searchParams;
  assert.strictEqual(tl.get('lang'), 'en'); // translates from original en ASR, not auto-dubbed de
  assert.strictEqual(tl.get('variant'), null);
  assert.strictEqual(tl.get('tlang'), 'tr');
});

test('buildYouTubeTracks keeps variant=gemini and name=CC on their own tracks without leaking to manual tracks', () => {
  const intercepted = 'https://www.youtube.com/api/timedtext?v=_c2e1NcI3Sc&pot=TOK&kind=asr&lang=en&variant=gemini&fmt=json3';
  const list = [
    { languageCode: 'en', name: { simpleText: 'English' }, baseUrl: 'https://www.youtube.com/api/timedtext?v=_c2e1NcI3Sc&lang=en' },
    { languageCode: 'en', name: { simpleText: 'English (CC)' }, baseUrl: 'https://www.youtube.com/api/timedtext?v=_c2e1NcI3Sc&lang=en&name=CC' },
    { languageCode: 'en', kind: 'asr', name: { simpleText: 'English (auto)' }, baseUrl: 'https://www.youtube.com/api/timedtext?v=_c2e1NcI3Sc&kind=asr&lang=en&variant=gemini' },
    { languageCode: 'tr', kind: 'asr', name: { simpleText: 'Turkish (auto-dub)' }, baseUrl: 'https://www.youtube.com/api/timedtext?v=_c2e1NcI3Sc&kind=asr&lang=tr&variant=timing-optimized' },
  ];
  const out = MW.buildYouTubeTracks(intercepted, list, ['en', 'tr']);
  assert.deepStrictEqual(out.map(t => t.id), ['yt:en', 'yt:en:n:CC', 'yt:en:asr', 'yt:tr:asr:timing-optimized', 'yt:tl:tr']);
  assert.strictEqual(new URL(out[0].url).searchParams.get('variant'), null);
  assert.strictEqual(new URL(out[0].url).searchParams.get('name'), null);
  assert.strictEqual(new URL(out[1].url).searchParams.get('name'), 'CC');
  assert.strictEqual(new URL(out[2].url).searchParams.get('variant'), 'gemini');
  assert.strictEqual(new URL(out[4].url).searchParams.get('lang'), 'en');
  assert.strictEqual(new URL(out[4].url).searchParams.get('kind'), null); // human English track used for tlang
});

test('primeYouTube skips auto-dubbed tracks and waits out pre-roll ads', () => {
  const calls = [];
  const tracks = [
    { languageCode: 'de', kind: 'asr', baseUrl: 'https://www.youtube.com/api/timedtext?v=x&kind=asr&lang=de&variant=timing-optimized' },
    { languageCode: 'en', kind: 'asr', baseUrl: 'https://www.youtube.com/api/timedtext?v=x&kind=asr&lang=en' },
  ];
  let ad = true;
  const pl = {
    classList: { contains: c => c === 'ad-showing' && ad },
    getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } }),
    getOption: () => ({}),
    loadModule: mod => calls.push(['loadModule', mod]),
    setOption: (mod, key, val) => calls.push(['setOption', mod, key, val]),
  };
  const st = { enabled: true, url: null, langs: ['en', 'tr'], forced: false };
  assert.strictEqual(MW.primeYouTube(pl, st), false);
  assert.deepStrictEqual(calls, []);
  ad = false;
  assert.strictEqual(MW.primeYouTube(pl, st), true);
  assert.deepStrictEqual(calls, [['loadModule', 'captions'], ['setOption', 'captions', 'track', { languageCode: 'en' }]]);
});

test('ytKey distinguishes variant, name and fmt while matching across tokens', () => {
  const a = MW.ytKey('https://www.youtube.com/api/timedtext?v=1&lang=en&kind=asr&fmt=json3&pot=AAA');
  const b = MW.ytKey('https://www.youtube.com/api/timedtext?v=1&lang=en&kind=asr&fmt=json3&pot=BBB');
  const dub = MW.ytKey('https://www.youtube.com/api/timedtext?v=1&lang=en&kind=asr&variant=timing-optimized&fmt=json3&pot=AAA');
  const srv = MW.ytKey('https://www.youtube.com/api/timedtext?v=1&lang=en&kind=asr&fmt=srv3&pot=AAA');
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, dub);
  assert.notStrictEqual(a, srv);
});

test('restoreYouTube puts back the caption preferences YouTube saved when we forced captions on', () => {
  const store = new Map([['yt-player-caption-persistence', JSON.stringify({ data: 'false' })]]);
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  try {
    const pl = {
      getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'tr', kind: 'asr', baseUrl: 'https://x/api/timedtext?lang=tr&kind=asr' }] } } }),
      getOption: () => null, loadModule() {},
      setOption: () => { store.set('yt-player-caption-persistence', JSON.stringify({ data: 'true' })); store.set('yt-player-caption-sticky-language', 'x'); },
    };
    const state = { enabled: true, url: null, langs: ['tr'] };
    assert.strictEqual(MW.primeYouTube(pl, state), true);
    assert.strictEqual(MW.restoreYouTube(pl, state), true);
    assert.strictEqual(store.get('yt-player-caption-persistence'), JSON.stringify({ data: 'false' }));
    assert.strictEqual(store.has('yt-player-caption-sticky-language'), false);
  } finally { delete globalThis.localStorage; }
});

test('primeYouTube leaves captions alone on a video spoken in the viewer\'s own language', () => {
  const calls = [];
  const pl = {
    getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en' }, { languageCode: 'tr', kind: 'asr' }] } } }),
    loadModule: () => calls.push('load'), setOption: () => calls.push('set'),
  };
  const st = { enabled: true, url: null, forced: false, langs: ['en', 'tr'] };
  assert.strictEqual(MW.primeYouTube(pl, st), false);
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(st.forced, false);
});

test('primeYouTube respects a viewer who already has captions on, and one who touches CC meanwhile', () => {
  const store = {};
  globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
  try {
    const mk = () => { const calls = []; return { calls, getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en' }, { languageCode: 'de' }] } } }), getOption: () => ({ languageCode: 'de' }), loadModule() {}, setOption: (...a) => calls.push(a) }; };
    // Captions on (viewer chose German): first tries leave everything alone; the last try sets ours, then puts German back.
    store['yt-player-caption-persistence'] = '{"data":"true"}';
    const pl = mk(), st = { enabled: true, url: null, forced: false, langs: ['en', 'tr'] };
    assert.strictEqual(MW.primeYouTube(pl, st), false);
    assert.deepStrictEqual(pl.calls, []);
    st.late = true;
    assert.strictEqual(MW.primeYouTube(pl, st), true);
    MW.restoreYouTube(pl, st);
    assert.deepStrictEqual(pl.calls.at(-1), ['captions', 'track', { languageCode: 'de' }]);
    assert.strictEqual(store['looptions-yt-saved'], undefined);
    // Captions off, viewer presses CC while we hold them: their choice is not undone.
    store['yt-player-caption-persistence'] = '{"data":"false"}';
    const pl2 = mk(), st2 = { enabled: true, url: null, forced: false, langs: ['en', 'tr'] };
    MW.primeYouTube(pl2, st2);
    store['yt-player-caption-persistence'] = '{"data":"true"}';
    st2.touched = true;
    MW.restoreYouTube(pl2, st2);
    assert.strictEqual(pl2.calls.length, 1);
    assert.strictEqual(store['yt-player-caption-persistence'], '{"data":"true"}');
    // A second tab priming in the window takes the first tab's saved values as the viewer's own.
    store['yt-player-caption-persistence'] = '{"data":"false"}';
    const a = mk(), sa = { enabled: true, url: null, forced: false, langs: ['en'] };
    MW.primeYouTube(a, sa);
    store['yt-player-caption-persistence'] = '{"data":"true"}'; // what tab A made YouTube write
    const b = mk(), sb = { enabled: true, url: null, forced: false, langs: ['en'] };
    assert.strictEqual(MW.primeYouTube(b, sb), true);
    assert.strictEqual(sb.forced, true);
    MW.restoreYouTube(b, sb);
    assert.strictEqual(store['yt-player-caption-persistence'], '{"data":"false"}');
  } finally { delete globalThis.localStorage; }
});

test('extractPrimeTracks reads subtitleUrls at any depth, keys the title by folder, skips bad entries', () => {
  const r = MW.extractPrimeTracks({ a: { b: { subtitleUrls: [
    { languageCode: 'en-us', displayName: 'English [CC]', subtype: 'CC', index: 0, url: 'https://cdn.example/t1/en.dfxp?sig=1' },
    { languageCode: 'tr-tr', displayName: 'Türkçe', subtype: 'Subtitle', index: 1, url: 'https://cdn.example/t1/tr.dfxp?sig=1' },
    { languageCode: 'es-419', displayName: 'Español', subtype: 'Forced', index: 2, url: 'https://cdn.example/t1/es.dfxp' },
    { languageCode: 'de', url: 'javascript:alert(1)' }, { languageCode: 'fr' }, null,
  ] } } });
  assert.strictEqual(r.key, 'cdn.example/t1/');
  assert.deepStrictEqual(r.tracks.map(t => [t.id, t.lang, t.label, t.source]), [
    ['pv:tr-tr:Subtitle:1', 'tr', 'Türkçe', 'primevideo'],
    ['pv:en-us:CC:0', 'en', 'English [CC]', 'primevideo'],
    ['pv:es-419:Forced:2', 'es', 'Español [Forced]', 'primevideo'],
  ]);
  assert.strictEqual(MW.extractPrimeTracks({ subtitleUrls: [] }), null);
  assert.strictEqual(MW.extractPrimeTracks({ nothing: 1 }), null);
});

test('looksLikeTTML accepts plain and prefixed roots only', () => {
  assert.ok(MW.looksLikeTTML('<?xml version="1.0"?>\n<tt xmlns="http://www.w3.org/ns/ttml">'));
  assert.ok(MW.looksLikeTTML('<tt:tt xmlns:tt="http://www.w3.org/ns/ttml">'));
  assert.ok(!MW.looksLikeTTML('<html><body>tt</body></html>'));
  assert.ok(!MW.looksLikeTTML('{"a":1}'));
});
