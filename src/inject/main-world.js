// Runs in the page's own JS world (MAIN) at document_start.
// Sees what isolated content scripts cannot: player objects (jwplayer, videojs, Playerjs), fetch/XHR bodies,
// YouTube's player response and Netflix's manifest. Talks to content.js through DOM CustomEvents.
(() => {
  const SUB_URL = /\.(vtt|webvtt|srt)(?:[?#]|$)|sub(title)?s?|caption|altyazi|timedtext/i;
  const SUB_TYPE = /vtt|subrip|ttml|text\/plain|octet-stream/i;
  const NF_FORMATS = ['webvtt-lssdh-ios8', 'imsc1.1', 'dfxp-ls-sdh', 'simplesdh'];

  // ---- pure helpers (unit tested in node) ----

  const looksLikeSubtitle = text => /^﻿?\s*(WEBVTT|\d+\s*\r?\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->)/.test(text);

  const parsePlayerjsSubtitle = (value, base) => {
    if (typeof value !== 'string' || !value) return [];
    return value.split(',').map(s => s.trim()).filter(Boolean).map(s => {
      const m = s.match(/^\[([^\]]*)\](.+)$/);
      return { url: new URL(m ? m[2] : s, base).href, label: m ? m[1] : '' };
    });
  };

  const extractNetflixTracks = obj => {
    const find = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 4) return null;
      if (Array.isArray(o.timedtexttracks)) return o;
      for (const v of Object.values(o)) { const r = find(v, depth + 1); if (r) return r; }
      return null;
    };
    const holder = find(obj, 0);
    if (!holder) return null;
    const tracks = [];
    for (const t of holder.timedtexttracks) {
      if (t.isNoneTrack || t.isForcedNarrative || !t.ttDownloadables) continue;
      const fmt = NF_FORMATS.find(f => t.ttDownloadables[f]);
      const dl = fmt && t.ttDownloadables[fmt];
      const url = dl && (dl.urls?.[0]?.url || Object.values(dl.downloadUrls || {})[0]);
      if (!url) continue;
      tracks.push({
        id: 'nf:' + (t.new_track_id || t.id || t.language + fmt), url,
        lang: String(t.language || '').split('-')[0],
        label: (t.languageDescription || t.language) + (t.rawTrackType === 'closedcaptions' ? ' [CC]' : ''),
        source: 'netflix',
      });
    }
    return { movieId: holder.movieId, tracks };
  };

  // Prime Video: the player asks this API for its playback resources; the answer lists every subtitle file (TTML).
  const PRIME_API = /Get(?:Vod)?PlaybackResources/i;
  const looksLikeTTML = text => /^﻿?\s*(<\?xml[^>]*>\s*)?<(\w+:)?tt[\s>]/.test(text);
  const extractPrimeTracks = obj => {
    const find = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 5) return null;
      if (Array.isArray(o.subtitleUrls)) return o.subtitleUrls;
      for (const v of Object.values(o)) { const r = find(v, depth + 1); if (r) return r; }
      return null;
    };
    const list = find(obj, 0);
    if (!list) return null;
    const tracks = [];
    list.forEach((t, i) => {
      if (!t || typeof t.url !== 'string' || !/^https?:/i.test(t.url)) return;
      const code = String(t.languageCode || '').toLowerCase();
      const name = String(t.displayName || code);
      tracks.push({
        id: 'pv:' + [code, t.subtype, t.index ?? i].filter(x => x !== undefined && x !== '').join(':'), url: t.url,
        lang: code.split(/[-_]/)[0], label: /forced/i.test(t.subtype) && !/forced/i.test(name) ? name + ' [Forced]' : name, source: 'primevideo',
      });
    });
    // Caption (CC/SDH) files are usually written in capitals and carry sound labels; plain subtitles come first so they are the ones picked, forced ones last.
    const rank = t => /forced/i.test(t.label) ? 2 : /\b(cc|sdh)\b/i.test(t.label + t.id) ? 1 : 0;
    tracks.sort((a, b) => rank(a) - rank(b));
    // A new title has other files; the key (first file's folder) tells titles apart while the signed query part changes on every response.
    let key = '';
    try { const u = new URL(tracks[0]?.url); key = u.hostname + u.pathname.replace(/[^/]*$/, ''); } catch {}
    return tracks.length ? { key, tracks } : null;
  };

  const isAutoDub = c => !!c?.baseUrl && /[?&]variant=timing-optimized(?:&|$)/.test(c.baseUrl);

  // The intercepted URL carries YouTube's proof-of-origin token; every other track is derived from it.
  const buildYouTubeTracks = (intercepted, captionTracks, wantLangs) => {
    const make = (c, tlang) => {
      const u = new URL(intercepted);
      const base = c.baseUrl ? new URL(c.baseUrl, intercepted).searchParams : null;
      u.searchParams.set('lang', base?.get('lang') || c.languageCode);
      const kind = base ? base.get('kind') : c.kind;
      if (kind) u.searchParams.set('kind', kind); else u.searchParams.delete('kind');
      for (const k of ['variant', 'name']) {
        const v = base?.get(k);
        if (v) u.searchParams.set(k, v); else u.searchParams.delete(k);
      }
      u.searchParams.delete('vss_id');
      if (tlang) u.searchParams.set('tlang', tlang); else u.searchParams.delete('tlang');
      u.searchParams.set('fmt', 'json3');
      return u.href;
    };
    const trackId = c => {
      const tName = c.baseUrl ? new URL(c.baseUrl, intercepted).searchParams.get('name') : null;
      return 'yt:' + c.languageCode + (c.kind ? ':' + c.kind : '') + (isAutoDub(c) ? ':timing-optimized' : '') + (tName ? ':n:' + tName : '');
    };
    const name = n => n?.simpleText || (n?.runs || []).map(r => r.text).join('') || '';
    const out = captionTracks.map(c => ({
      id: trackId(c),
      url: make(c), lang: c.languageCode.split('-')[0], label: name(c.name),
      source: 'youtube', fetchIn: 'page',
    }));
    const canTranslate = c => c.isTranslatable !== false;
    const src = captionTracks.find(c => !c.kind && canTranslate(c) && c.languageCode.split('-')[0] === wantLangs?.[0])
      || captionTracks.find(c => !c.kind && canTranslate(c))
      || captionTracks.find(c => !isAutoDub(c) && canTranslate(c))
      || captionTracks.find(canTranslate)
      || captionTracks[0];
    for (const lang of wantLangs || []) {
      if (!src || !lang || out.some(t => t.lang === lang && !t.id.includes(':timing-optimized'))) continue;
      out.push({ id: 'yt:tl:' + lang, url: make(src, lang), lang, label: 'YouTube çevirisi', source: 'youtube', fetchIn: 'page' });
    }
    return out;
  };

  const YT_PREFS = ['yt-player-caption-persistence', 'yt-player-caption-sticky-language'];
  const MARK = 'looptions-yt-saved';
  const TAB = Math.random().toString(36).slice(2); // owner tag: only the tab that wrote the mark clears it
  const readMark = () => { try { const m = JSON.parse(localStorage.getItem(MARK)); return Date.now() - m.t < 15000 ? m : null; } catch { return null; } };
  const readPref = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const writePref = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} };

  // Only prime YouTube captions while the extension is enabled, and track whether we turned them on so we can turn them back off.
  const primeYouTube = (pl, state) => {
    if (!state.enabled || state.url || !pl || pl.classList?.contains?.('ad-showing')) return false;
    const list = pl.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    if (!list.length) return false;
    const langs = state.langs || [];
    // Spoken in the viewer's own language: Looptions stays off for it, so YouTube's captions must not be touched at all.
    if (list.some(c => c.kind === 'asr' && !isAutoDub(c) && c.languageCode.split('-')[0] === langs[1])) return false;
    const pick = list.find(c => !isAutoDub(c) && langs.includes(c.languageCode.split('-')[0]))
      || list.find(c => !isAutoDub(c))
      || list[0];
    // The player reports a preselected track even while captions are off, so in a browser the saved preference decides.
    // A second tab priming at the same moment would read our temporary "on" as the viewer's choice: it takes the values we saved instead.
    const mark = readMark();
    const saved = mark?.saved || YT_PREFS.map(k => [k, readPref(k)]);
    const alreadyOn = typeof localStorage === 'undefined' ? !!pl.getOption?.('captions', 'track')?.languageCode
      : /"data":\s*"true"/.test(saved[0][1] || '');
    // Captions already on: YouTube fetches them itself, so wait for its token. Only on the last try do we set our own track (and put theirs back).
    if (alreadyOn && !state.late) return false;
    state.prev = alreadyOn ? pl.getOption?.('captions', 'track')?.languageCode || null : null;
    state.forced = true; state.touched = false; state.saved = saved;
    if (!mark) writePref(MARK, JSON.stringify({ t: Date.now(), saved, o: TAB }));
    pl.loadModule?.('captions');
    pl.setOption?.('captions', 'track', { languageCode: pick.languageCode });
    return true;
  };

  const restoreYouTube = (pl, state) => {
    if (!state.forced) return false;
    state.forced = false;
    const { touched, prev } = state;
    state.touched = false; state.prev = null;
    // The viewer used the CC button or the 'c' key meanwhile: what they chose stands.
    if (!touched) {
      pl?.setOption?.('captions', 'track', prev ? { languageCode: prev } : {});
      // setOption makes YouTube remember "captions on" for every later video, even with Looptions off: put the old values back.
      (state.saved || []).forEach(([k, v]) => writePref(k, v));
    }
    state.saved = null;
    const mark = readMark();
    if (!mark || mark.o === TAB) writePref(MARK, null); // another tab's mark stays until its owner restores
    return true;
  };

  const ytKey = (u, base = 'https://www.youtube.com') => {
    const p = new URL(u, base).searchParams;
    return ['v', 'lang', 'kind', 'variant', 'name', 'tlang', 'fmt'].map(k => p.get(k) || '').join('|');
  };

  if (typeof window === 'undefined') {
    module.exports = { looksLikeSubtitle, looksLikeTTML, extractPrimeTracks, parsePlayerjsSubtitle, extractNetflixTracks, buildYouTubeTracks, primeYouTube, restoreYouTube, ytKey };
    return;
  }
  if (window.__looptionsMain) return;
  window.__looptionsMain = true;

  // ---- bridge ----

  const queue = []; // replayed when content.js (document_idle) says hello
  const emit = msg => {
    queue.push(msg);
    if (queue.length > 60) queue.shift();
    document.dispatchEvent(new CustomEvent('looptions:to-ext', { detail: JSON.stringify(msg) }));
  };
  const sentUrls = new Set();
  const emitTracks = tracks => {
    const fresh = tracks.filter(t => t.url && !sentUrls.has(t.id || t.url));
    fresh.forEach(t => sentUrls.add(t.id || t.url));
    if (fresh.length) emit({ kind: 'tracks', tracks: fresh });
  };
  const reset = () => { sentUrls.clear(); queue.length = 0; emit({ kind: 'reset' }); };

  const isYT = /(^|\.)youtube\.com$/.test(location.hostname);
  const isPrime = /(^|\.)(primevideo\.com|amazon\.[a-z.]+)$/.test(location.hostname);
  const prime = { key: '', urls: new Set() };
  const primeHandle = obj => {
    const r = extractPrimeTracks(obj);
    if (!r) return;
    if (r.key !== prime.key) { prime.key = r.key; prime.urls.clear(); reset(); } // another title
    r.tracks.forEach(t => prime.urls.add(t.url));
    emitTracks(r.tracks);
  };
  const yt = { url: null, langs: [], enabled: false, forced: false, timer: 0 };
  const ytVeil = on => { const el = document.getElementById('looptions-yt-veil'); if (!on) return el?.remove(); if (el) return; const s = document.createElement('style'); s.id = 'looptions-yt-veil'; s.textContent = '.ytp-caption-window-container{visibility:hidden!important}'; (document.head || document.documentElement).appendChild(s); }; // the moment we hold YouTube's captions on, nothing of theirs may show
  const ytRestore = () => { try { restoreYouTube(document.getElementById('movie_player'), yt); } catch {} clearTimeout(yt.guard); ytVeil(false); };
  const ytTouch = e => {
    if (!yt.forced || !e.isTrusted) return;
    const t = e.target;
    if (e.type === 'keydown' ? e.key === 'c' && !t?.closest?.('input,textarea,[contenteditable]') : t?.closest?.('.ytp-subtitles-button,.ytp-menuitem')) yt.touched = true;
  };
  document.addEventListener('keydown', ytTouch, true);
  document.addEventListener('click', ytTouch, true);
  addEventListener('pagehide', ytRestore); // closing the tab must not leave YouTube's captions preference switched on
  const pageVideoId = () => new URLSearchParams(location.search).get('v') || location.pathname.match(/^\/(?:shorts|embed|live)\/([^/?#]+)/)?.[1] || '';
  const activeVideoId = () => document.getElementById('movie_player')?.getPlayerResponse?.()?.videoDetails?.videoId || pageVideoId();
  const hasCurrentYtUrl = () => {
    if (!yt.url) return false;
    const v = new URL(yt.url, location.href).searchParams.get('v'), cur = activeVideoId();
    return !!v && (!cur || v === cur);
  };
  const ytSchedule = (tries = 4, adTries = 25) => {
    if (!isYT || !yt.enabled || tries <= 0 || adTries <= 0) return;
    clearTimeout(yt.timer);
    yt.timer = setTimeout(() => {
      yt.timer = 0;
      if (!yt.enabled) return;
      const pl = document.getElementById('movie_player');
      if (pl?.classList?.contains?.('ad-showing')) return ytSchedule(tries, adTries - 1);
      if (yt.url && !hasCurrentYtUrl()) yt.url = null;
      if (yt.url) { if (!sentUrls.size) ytEmit(); return; }
      yt.late = tries <= 1;
      // No token within 10 s means YouTube is not fetching captions: do not leave them forced on for good.
      try { if (primeYouTube(pl, yt) && yt.forced) { ytVeil(true); clearTimeout(yt.guard); yt.guard = setTimeout(ytRestore, 10000); } } catch {}
      const pr = pl?.getPlayerResponse?.();
      const hasTracks = !!pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks?.length;
      if (!yt.url && (pl ? (!pr?.videoDetails?.videoId || hasTracks) : !!pageVideoId())) ytSchedule(tries - 1, adTries);
    }, 1500);
  };
  const ytBodies = new Map(); // "v|lang|kind|variant|name|tlang|fmt" -> Promise<text> of responses YouTube itself fetched
  document.addEventListener('looptions:to-page', e => {
    let m; try { m = JSON.parse(e.detail); } catch { return; }
    if (m.kind === 'hello') queue.forEach(q => document.dispatchEvent(new CustomEvent('looptions:to-ext', { detail: JSON.stringify(q) })));
    if (m.kind === 'prefs') {
      yt.langs = m.langs || [];
      const wasEnabled = yt.enabled;
      yt.enabled = !!m.enabled;
      if (!yt.enabled) { clearTimeout(yt.timer); yt.timer = 0; ytRestore(); }
      else {
        if (yt.url && !hasCurrentYtUrl()) yt.url = null;
        if (yt.url) ytEmit();
        else if (!wasEnabled) ytSchedule();
      }
    }
    if (m.kind === 'fetch') {
      // Reuse a body YouTube's player already downloaded: every extra timedtext request counts toward its rate limit.
      const cached = /\/api\/timedtext/.test(m.url) && ytBodies.get(ytKey(m.url));
      (cached || origFetch(m.url, { credentials: 'include' }).then(r => r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status))).then(t => t?.trim() ? t : Promise.reject(new Error('empty'))))
        .then(text => emit({ kind: 'fetched', id: m.id, text }), err => emit({ kind: 'fetched', id: m.id, error: String(err) }));
    }
  });

  // Keep patched functions looking native to pages that check toString().
  const disguise = (fn, orig) => {
    try { Object.defineProperty(fn, 'toString', { value: () => Function.prototype.toString.call(orig) }); } catch {}
    return fn;
  };

  // ---- network sniffing: subtitle bodies, YouTube timedtext ----

  const inspect = (url, type, size, getText) => {
    if (!url) return;
    if (/\/api\/timedtext/.test(url) && /youtube\.com$/.test(location.hostname)) {
      const body = getText().then(t => t?.trim() ? t : Promise.reject(new Error('empty')));
      body.catch(() => ytBodies.delete(ytKey(url)));
      if (ytBodies.size > 30) ytBodies.clear();
      ytBodies.set(ytKey(url), body);
      const reqV = new URL(url, location.href).searchParams.get('v'), curV = activeVideoId();
      if (reqV && (!curV || reqV === curV) && (!/[?&]tlang=/.test(url) || !yt.url)) {
        yt.url = url;
        if (document.getElementById('movie_player')?.classList?.contains?.('ad-showing')) ytSchedule();
        else ytEmit();
        body.then(ytRestore, ytRestore); // the token is ours now; YouTube's own captions go back to how the viewer had them
      }
      return;
    }
    if (isPrime && PRIME_API.test(url)) { getText().then(t => primeHandle(JSON.parse(t)), () => {}).catch(() => {}); return; }
    // Prime's own TTML downloads: any XML subtitle file counts there, even without "sub" in the URL or a TTML content type.
    const primeXml = isPrime && !prime.urls.has(url) && (/\.(dfxp|ttml|xml)(?:[?#]|$)/i.test(url) || /ttml|dfxp|\bxml\b/i.test(type));
    if (!primeXml && !SUB_URL.test(url) && !/vtt|subrip|ttml/i.test(type)) return;
    if (!primeXml && type && !SUB_TYPE.test(type)) return;
    if (size > 3e6) return;
    getText().then(text => {
      if (!(looksLikeSubtitle(text) || (primeXml && looksLikeTTML(text))) || sentUrls.has(url)) return;
      // A body already decoded with the wrong charset (XHR text) is useless; background refetches the bytes.
      if (text.includes('�')) emitTracks([{ url, source: 'network' }]);
      else { sentUrls.add(url); emit({ kind: 'subtitle', url, text }); }
    }, () => {});
  };

  // Same rule as DS.decodeSubtitle (not reachable from this world): strict UTF-8, else windows-1254.
  const decode = buf => {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch { return new TextDecoder('windows-1254').decode(buf); }
  };

  const origFetch = window.fetch;
  window.fetch = disguise(function (...args) {
    const p = origFetch.apply(this, args);
    p.then(r => inspect(r.url, r.headers.get('content-type') || '', +(r.headers.get('content-length') || 0), () => r.ok ? r.clone().arrayBuffer().then(decode) : Promise.reject(new Error('HTTP ' + r.status))), () => {});
    return p;
  }, origFetch);

  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = disguise(function (...args) {
    this.addEventListener('load', () => {
      if (isPrime && PRIME_API.test(this.responseURL)) { try { primeHandle(this.responseType === 'json' ? this.response : JSON.parse(this.responseText)); } catch {} return; }
      if (this.responseType && this.responseType !== 'text') return;
      inspect(this.responseURL, this.getResponseHeader('content-type') || '', 0, () => this.status < 400 ? Promise.resolve(this.responseText) : Promise.reject(new Error('HTTP ' + this.status)));
    });
    return origSend.apply(this, args);
  }, origSend);

  // ---- player adapters ----

  const scanPlayers = () => {
    const out = [];
    try {
      if (typeof window.jwplayer === 'function') {
        for (const el of document.querySelectorAll('.jwplayer, [id^="jwplayer"]')) {
          const item = window.jwplayer(el.id)?.getPlaylistItem?.();
          for (const t of item?.tracks || []) {
            if (t.file && /captions|subtitles/.test(t.kind || 'captions')) out.push({ url: new URL(t.file, location.href).href, label: t.label || '', lang: t.language || '', source: 'jwplayer' });
          }
        }
      }
    } catch {}
    try {
      for (const p of Object.values(window.videojs?.getPlayers?.() || {})) {
        const list = p?.textTracks?.() || [];
        for (let i = 0; i < list.length; i++) {
          const t = list[i];
          if (t.src && /captions|subtitles/.test(t.kind)) out.push({ url: new URL(t.src, location.href).href, label: t.label || '', lang: t.language || '', source: 'videojs' });
        }
      }
    } catch {}
    emitTracks(out);
  };
  setInterval(scanPlayers, 1500);

  // Playerjs (common on Turkish sites) takes subtitles as "[Label]url,[Label]url" in its constructor options.
  let realPlayerjs;
  try {
    Object.defineProperty(window, 'Playerjs', {
      configurable: true,
      get: () => realPlayerjs,
      set: v => {
        realPlayerjs = typeof v !== 'function' ? v : new Proxy(v, {
          construct(target, args, nt) {
            try { emitTracks(parsePlayerjsSubtitle(args[0]?.subtitle, location.href).map(t => ({ ...t, source: 'playerjs' }))); } catch {}
            return Reflect.construct(target, args, nt);
          },
        });
      },
    });
  } catch {}

  // ---- YouTube ----

  function ytEmit() {
    const pl = document.getElementById('movie_player');
    if (pl?.classList?.contains?.('ad-showing')) return;
    const pr = pl?.getPlayerResponse?.();
    const list = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const v = yt.url && new URL(yt.url, location.href).searchParams.get('v');
    if (v && (!pr?.videoDetails?.videoId || v === pr.videoDetails.videoId) && list.length) {
      emitTracks(buildYouTubeTracks(yt.url, list, yt.langs));
    }
  }
  if (isYT) {
    document.addEventListener('yt-navigate-start', () => { clearTimeout(yt.timer); yt.timer = 0; ytRestore(); yt.url = null; reset(); });
    // The timedtext request (with its token) only happens once captions load; ask the player to load them while enabled.
    // shortcut: uses the player's undocumented API; if it changes, the user turns captions on once by hand.
    document.addEventListener('yt-navigate-finish', () => { if (yt.enabled) ytSchedule(); });
  }

  // ---- Netflix ----

  if (/(^|\.)netflix\.com$/.test(location.hostname)) {
    let movieId = null;
    const origParse = JSON.parse;
    JSON.parse = disguise(function (text, reviver) {
      const v = origParse.call(this, text, reviver);
      try {
        if (typeof text === 'string' && text.length > 500 && text.includes('timedtexttracks')) {
          const r = extractNetflixTracks(v);
          if (r) {
            if (r.movieId !== movieId) { movieId = r.movieId; reset(); }
            emitTracks(r.tracks);
          }
        }
      } catch {}
      return v;
    }, origParse);
    // Ask the manifest for WebVTT alongside the formats Netflix already requests.
    const origStringify = JSON.stringify;
    JSON.stringify = disguise(function (value, ...rest) {
      try {
        const profiles = value?.params?.profiles || value?.profiles;
        if (Array.isArray(profiles) && profiles.some(p => /imsc|dfxp|simplesdh/.test(p)) && !profiles.includes(NF_FORMATS[0])) profiles.unshift(NF_FORMATS[0]);
      } catch {}
      return origStringify.call(this, value, ...rest);
    }, origStringify);
  }
})();
