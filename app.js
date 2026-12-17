/* ==========================================================================
   AUDIO INSTALLATION CONTROLLER
   Web Audio API · tre tracce indipendenti · crossfade equal-power
   ========================================================================== */
'use strict';

/* ---------------------------------------------------------------------------
   CONFIGURAZIONE
   Per sostituire gli audio predefiniti basta sovrascrivere i file in
   assets/audio/ mantenendo gli stessi nomi, oppure cambiare i percorsi qui.
   --------------------------------------------------------------------------- */
const CONFIG = {
  version: '1.0.0',
  tracks: [
    { file: 'assets/audio/pannello1.mp3', name: 'primo.mp3 (audio di prova)' },
    { file: 'assets/audio/pannello2.mp3', name: 'secondo.mp3 (audio di prova)' },
    { file: 'assets/audio/pannello3.mp3', name: '3.mp3 (audio di prova)' },
  ],
     // Passaggio automatico: a fine traccia parte il crossfade col pannello successivo,
  // dopo l'ultimo pannello sfuma tutto (STOP). true = attivo, false = spento
  autoAdvance: true,
  crossfadeDefault: 2.0,   // secondi
  stopFadeDefault: 2.0,    // secondi
  fadeMin: 0.5,
  fadeMax: 10,
  fadeStep: 0.5,
  outputLostFade: 0.4,     // dissolvenza rapida se il sistema interrompe l'uscita
  replaceFade: 1.0,        // dissolvenza prima di sostituire una traccia in riproduzione
  longTrackWarnSeconds: 20 * 60,
  uiTickMs: 100,
};
const SETTINGS_KEY = 'aic-settings-v1';
const DB_NAME = 'aic-db';
const DB_STORE = 'tracks';
const HALF_PI = Math.PI / 2;

/* ---------------------------------------------------------------------------
   UTILITÀ
   --------------------------------------------------------------------------- */
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fmt(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function fmtBytes(n) {
  if (!isFinite(n)) return '?';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}
function setText(el, txt) { if (el && el.textContent !== txt) el.textContent = txt; }
function vibrate(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) { /* ignorato */ } }
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* Registro eventi (visibile nelle impostazioni) */
const logEntries = [];
function log(msg, level = 'info') {
  const d = new Date();
  const t = d.toTimeString().slice(0, 8);
  logEntries.unshift({ t, msg, level });
  if (logEntries.length > 60) logEntries.pop();
  if (level === 'err') console.error('[AIC]', msg); else console.log('[AIC]', msg);
  if (!$('settings').hidden) renderLog();
}

/* ---------------------------------------------------------------------------
   IMPOSTAZIONI (localStorage)
   --------------------------------------------------------------------------- */
const settings = {
  crossfade: CONFIG.crossfadeDefault,
  stopFade: CONFIG.stopFadeDefault,
  volumes: [1, 1, 1],
  wakeLock: true,
  guard: true,
};
function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return;
    const s = JSON.parse(raw);
    if (typeof s.crossfade === 'number') settings.crossfade = clamp(s.crossfade, CONFIG.fadeMin, CONFIG.fadeMax);
    if (typeof s.stopFade === 'number') settings.stopFade = clamp(s.stopFade, CONFIG.fadeMin, CONFIG.fadeMax);
    if (Array.isArray(s.volumes) && s.volumes.length === 3) settings.volumes = s.volumes.map((v) => clamp(Number(v) || 0, 0, 1));
    if (typeof s.wakeLock === 'boolean') settings.wakeLock = s.wakeLock;
    if (typeof s.guard === 'boolean') settings.guard = s.guard;
  } catch (e) { /* impostazioni predefinite */ }
}
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* non persistente */ }
}

/* ---------------------------------------------------------------------------
   INDEXEDDB — file caricati dall'operatore (persistenza tra sessioni)
   --------------------------------------------------------------------------- */
let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('IndexedDB non disponibile')); return; }
    let req;
    try { req = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => { req.result.createObjectStore(DB_STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('apertura database fallita'));
    req.onblocked = () => reject(new Error('database bloccato'));
  });
  return dbPromise;
}
async function idbRun(mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, mode);
    const req = fn(tx.objectStore(DB_STORE));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error || new Error('errore database'));
    tx.onabort = () => reject(tx.error || new Error('operazione annullata (spazio insufficiente?)'));
  });
}
const idbGet = (i) => idbRun('readonly', (s) => s.get('panel' + i));
const idbPut = (i, rec) => idbRun('readwrite', (s) => s.put(rec, 'panel' + i));
const idbDel = (i) => idbRun('readwrite', (s) => s.delete('panel' + i));

/* ---------------------------------------------------------------------------
   MOTORE AUDIO
   Grafo per ogni traccia:
     AudioBufferSourceNode → fadeGain (dissolvenze) → trimGain (volume) → master → uscita
   Un AudioBufferSourceNode è "usa e getta": viene creato a ogni avvio/ripresa
   e fermato+scollegato a ogni pausa, così una traccia in pausa non consuma
   risorse di riproduzione. La posizione è conservata in `offset`.
   --------------------------------------------------------------------------- */
let ctx = null;
let master = null;
let started = false;       // l'operatore ha premuto AVVIA INSTALLAZIONE
let selected = null;       // indice del pannello selezionato (null = fermo)

const tracks = CONFIG.tracks.map((cfg, i) => ({
  i,
  cfg,
  buffer: null,
  name: cfg.name,
  origin: null,            // 'default' | 'user'
  fileSize: null,
  load: 'loading',         // 'loading' | 'ready' | 'error'
  loadMsg: 'Caricamento…',
  status: 'never',         // 'never' | 'playing' | 'paused' | 'ended'
  offset: 0,               // posizione (s) quando ferma, o di partenza quando suona
  startedAt: 0,            // ctx.currentTime al momento dell'avvio della sorgente
  src: null,
  token: 0,
  fadeGain: null,
  trimGain: null,
  env: { kind: 'hold', t0: 0, dur: 0, v0: 0 },
  busy: false,             // sostituzione file in corso
}));

function createAudioContext() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error('Questo browser non supporta la Web Audio API.');
  try { ctx = new AC({ latencyHint: 'playback' }); } catch (e) { ctx = new AC(); }
  master = ctx.createGain();
  master.gain.value = 1;
  master.connect(ctx.destination);
  for (const tr of tracks) {
    tr.trimGain = ctx.createGain();
    tr.trimGain.gain.value = settings.volumes[tr.i];
    tr.trimGain.connect(master);
    tr.fadeGain = ctx.createGain();
    tr.fadeGain.gain.value = 0;
    tr.fadeGain.connect(tr.trimGain);
  }
  ctx.onstatechange = onContextStateChange;
  log('AudioContext creato (' + ctx.sampleRate + ' Hz)');
}

/* decodeAudioData compatibile sia con la versione a Promise sia con quella a callback (vecchi Safari) */
function decodeAudio(arrayBuffer) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ok = (b) => { if (!settled) { settled = true; resolve(b); } };
    const ko = (e) => { if (!settled) { settled = true; reject(e || new Error('decodifica non riuscita')); } };
    try {
      const p = ctx.decodeAudioData(arrayBuffer, ok, ko);
      if (p && typeof p.then === 'function') p.then(ok, ko);
    } catch (e) { ko(e); }
  });
}

/* ---- Inviluppi di volume ----
   Crossfade equal-power, con garanzia che la potenza totale non superi 1
   anche durante cambi rapidi e transizioni sovrapposte:
     uscita:  v(p) = v0 · cos(p·π/2)
     entrata: v(p) = sqrt(v0² + (1 − v0²) · sin²(p·π/2))
   L'inviluppo è calcolato in JS (così il valore corrente è sempre noto con
   precisione) e programmato sull'AudioParam come una spezzata fitta di rampe
   lineari: nessun salto di guadagno, quindi nessun click. */
function envValue(env, t) {
  if (env.kind === 'hold' || env.dur <= 0) return env.v0;
  const p = clamp((t - env.t0) / env.dur, 0, 1);
  if (env.kind === 'in') {
    const s = Math.sin(p * HALF_PI);
    return Math.sqrt(env.v0 * env.v0 + (1 - env.v0 * env.v0) * s * s);
  }
  return p >= 1 ? 0 : env.v0 * Math.cos(p * HALF_PI);
}
function envRemaining(env, t) {
  return env.kind === 'hold' ? 0 : Math.max(0, env.t0 + env.dur - t);
}
function envProgress(env, t) {
  return env.kind === 'hold' || env.dur <= 0 ? 1 : clamp((t - env.t0) / env.dur, 0, 1);
}
function currentGain(tr) { return ctx ? envValue(tr.env, ctx.currentTime) : 0; }

function applyEnvelope(tr, kind, dur, at) {
  const now = typeof at === 'number' ? at : ctx.currentTime;
  const g = tr.fadeGain.gain;
  const v0 = envValue(tr.env, now);
  tr.env = { kind, t0: now, dur, v0 };
  g.cancelScheduledValues(now);
  g.setValueAtTime(v0, now);
  if (kind === 'hold') return;
  const steps = Math.max(8, Math.ceil(dur * 40));
  for (let k = 1; k <= steps; k++) {
    const t = now + (dur * k) / steps;
    g.linearRampToValueAtTime(envValue(tr.env, t), t);
  }
}
function holdGain(tr, v, at) {
  const now = typeof at === 'number' ? at : ctx.currentTime;
  tr.env = { kind: 'hold', t0: now, dur: 0, v0: v };
  const g = tr.fadeGain.gain;
  g.cancelScheduledValues(now);
  g.setValueAtTime(v, now);
}
/* `at`: istante comune a tutte le tracce coinvolte nella stessa transizione,
   così gli inviluppi restano allineati al campione. */
function fadeIn(tr, dur, at) { applyEnvelope(tr, 'in', dur, at); }
function fadeOut(tr, dur, at) {
  const now = typeof at === 'number' ? at : ctx.currentTime;
  if (tr.env.kind === 'out') {
    const rem = envRemaining(tr.env, now);
    if (rem <= 0.02) return;              // sta già finendo
    dur = Math.min(dur, rem);             // mai rallentare una dissolvenza già in corso
  }
  applyEnvelope(tr, 'out', dur, now);
}

function positionOf(tr) {
  if (!tr.buffer) return 0;
  if (tr.status === 'playing') {
    return Math.min(tr.buffer.duration, tr.offset + Math.max(0, ctx.currentTime - tr.startedAt));
  }
  return tr.offset;
}

function startSource(tr, at) {
  let off = tr.status === 'paused' ? tr.offset : 0;   // mai avviata o terminata → dall'inizio
  if (off >= tr.buffer.duration - 0.05) off = 0;
  const src = ctx.createBufferSource();
  src.buffer = tr.buffer;
  src.connect(tr.fadeGain);
  const token = ++tr.token;
  src.onended = () => {
    if (token !== tr.token || tr.src !== src) return;  // fermata da noi: ignorare
    onNaturalEnd(tr);
  };
  const now = typeof at === 'number' ? at : ctx.currentTime;
  holdGain(tr, 0, now);
  src.start(now, off);
  tr.src = src;
  tr.startedAt = now;
  tr.offset = off;
  tr.status = 'playing';
  log(`Pannello ${tr.i + 1}: avvio da ${fmt(off)}`);
}

function releaseSource(tr) {
  const s = tr.src;
  if (!s) return;
  tr.token++;
  tr.src = null;
  s.onended = null;
  try { s.stop(); } catch (e) { /* già fermata */ }
  try { s.disconnect(); } catch (e) { /* già scollegata */ }
}

function pauseTrack(tr) {
  if (tr.status !== 'playing') return;
  const pos = positionOf(tr);
  releaseSource(tr);
  holdGain(tr, 0);
  tr.offset = pos;
  tr.status = 'paused';
  log(`Pannello ${tr.i + 1}: in pausa a ${fmt(pos)}`);
}

function onNaturalEnd(tr) {
  const s = tr.src;
  tr.src = null;
  tr.token++;
  try { if (s) s.disconnect(); } catch (e) { /* */ }
  holdGain(tr, 0);
  tr.status = 'ended';
  tr.offset = tr.buffer ? tr.buffer.duration : 0;
  log(`Pannello ${tr.i + 1}: traccia terminata`);
  render();
}

/* ---- Azioni dell'operatore ---- */
function kickAudio() {
  // Chiamata in modo sincrono dentro il gesto dell'utente (requisito iOS/Chrome).
  if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') {
    ctx.resume().catch((e) => log('Ripresa audio non riuscita: ' + e.message, 'warn'));
  }
  keepAlivePlay();
}

function selectPanel(i) {
  if (!started || !ctx) return;
  const tr = tracks[i];
  if (tr.busy) { flashBanner(`Pannello ${i + 1}: sostituzione del file in corso.`); return; }
  if (!tr.buffer) { flashBanner(`Pannello ${i + 1}: nessun audio caricato.`); return; }
  kickAudio();
  vibrate(15);
  hideBanner('output');

  // Già selezionato e già in riproduzione (o in entrata): nessuna azione.
  if (selected === i && tr.status === 'playing' && tr.env.kind !== 'out') return;

  const D = settings.crossfade;
  const prev = selected;
  selected = i;
  const now = ctx.currentTime;

  // 1) tutte le altre tracce udibili scendono (anche quelle già in uscita, ricalcolate)
  for (const t of tracks) {
    if (t !== tr && t.status === 'playing') fadeOut(t, D, now);
  }
  // 2) la traccia scelta parte o riprende (se era in uscita, inverte la dissolvenza
  //    dal volume attuale senza interruzioni)
  if (tr.status !== 'playing') startSource(tr, now);
  fadeIn(tr, D, now);

  log(`Selezionato Pannello ${i + 1}` + (prev !== null && prev !== i ? ` (da ${prev + 1}), crossfade ${D}s` : ''));
  render();
}

function stopAll(dur, reason) {
  if (!ctx) return false;
  const d = typeof dur === 'number' ? dur : settings.stopFade;
  selected = null;
  let any = false;
  const now = ctx.currentTime;
  for (const t of tracks) {
    if (t.status === 'playing') { fadeOut(t, d, now); any = true; }
  }
  log((reason || 'STOP generale') + (any ? ` — dissolvenza ${d}s` : ' — nessuna traccia attiva'));
  render();
  return any;
}
/* Riporta tutti gli audio all'inizio, senza conferma */
async function resetAllTracks() {
  if (!ctx) return;
  vibrate(30);
  showResetFlash();
  const anyPlaying = stopAll(undefined, 'Reset');
  if (anyPlaying) await sleep(settings.stopFade * 1000 + 150);
  for (const t of tracks) {
    if (t.status === 'playing') continue;   // scelto di nuovo durante l'attesa: non toccarlo
    t.offset = 0;
    if (t.buffer) t.status = 'never';
  }
  log('Reset: tutti gli audio riportati all\'inizio');
  render();
}

/* Scritta veloce "RESET CONFERMATO" in stile hacker */
function showResetFlash() {
  const old = document.getElementById('reset-flash');
  if (old) old.remove();
  const box = document.createElement('div');
  box.id = 'reset-flash';
  const txt = document.createElement('div');
  txt.className = 'rf-text';
  box.appendChild(txt);
  document.body.appendChild(box);
  const frase = 'RESET CONFERMATO';
  const simboli = '!<>-_/\\[]{}=+*^?#01';
  let frame = 0;
  const timer = setInterval(() => {
    frame++;
    let out = '';
    for (let i = 0; i < frase.length; i++) {
      if (frase[i] === ' ' || frame > 3 + i) out += frase[i];
      else out += simboli[Math.floor(Math.random() * simboli.length)];
    }
    txt.textContent = out;
    if (frame > 3 + frase.length) clearInterval(timer);
  }, 40);
  setTimeout(() => { clearInterval(timer); box.remove(); }, 1600);
}
/* Passaggio automatico: quando la traccia attiva sta per finire,
   parte il crossfade col pannello successivo; dopo l'ultimo, STOP. */
function autoAdvance() {
  if (!CONFIG.autoAdvance || !ctx || ctx.state !== 'running' || selected === null) return;
  const tr = tracks[selected];
  if (tr.status !== 'playing' || tr.env.kind === 'out' || !tr.buffer) return;
  const rimasto = tr.buffer.duration - positionOf(tr);
  if (rimasto > settings.crossfade) return;
  const next = tracks[selected + 1];
  if (next && next.buffer && !next.busy) {
    log(`Passaggio automatico: Pannello ${tr.i + 1} → Pannello ${next.i + 1}`);
    selectPanel(next.i);
  } else {
    stopAll(Math.max(0.3, rimasto), 'Fine sequenza');
  }
}
/* Controllo periodico: mette davvero in pausa le tracce la cui dissolvenza in uscita è finita. */
function housekeeping() {
  if (!ctx) return;
  const now = ctx.currentTime;
  for (const t of tracks) {
    if (t.status === 'playing' && t.env.kind === 'out' && now >= t.env.t0 + t.env.dur) pauseTrack(t);
  }
   autoAdvance();
}

function setTrackVolume(i, v) {
  settings.volumes[i] = v;
  saveSettings();
  if (ctx) {
    const g = tracks[i].trimGain.gain;
    const now = ctx.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.setTargetAtTime(v, now, 0.04);   // transizione morbida, nessun click
  }
}

/* ---------------------------------------------------------------------------
   CARICAMENTO FILE
   --------------------------------------------------------------------------- */
function setBuffer(tr, buffer, name, origin, size) {
  tr.buffer = buffer;
  tr.name = name;
  tr.origin = origin;
  tr.fileSize = size || null;
  tr.load = 'ready';
  tr.loadMsg = '';
  tr.status = 'never';
  tr.offset = 0;
  const mb = (buffer.duration * buffer.sampleRate * buffer.numberOfChannels * 4) / 1048576;
  log(`Pannello ${tr.i + 1}: pronto "${name}" (${fmt(buffer.duration)}, ${buffer.numberOfChannels} can., ~${mb.toFixed(0)} MB in memoria)`);
  if (buffer.duration > CONFIG.longTrackWarnSeconds) {
    log(`Pannello ${tr.i + 1}: traccia molto lunga, uso di memoria elevato (~${mb.toFixed(0)} MB)`, 'warn');
  }
}

async function fetchDefault(tr) {
  const res = await fetch(tr.cfg.file);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const ab = await res.arrayBuffer();
  const size = ab.byteLength;
  const buf = await decodeAudio(ab);
  if (!buf || buf.duration < 0.1) throw new Error('file vuoto');
  return { buf, size };
}

async function loadInitialTracks() {
  for (const tr of tracks) {
    tr.load = 'loading';
    tr.loadMsg = 'Caricamento…';
    renderLoad();
    let done = false;
    try {
      const rec = await idbGet(tr.i);
      if (rec && rec.data) {
        const buf = await decodeAudio(rec.data);
        setBuffer(tr, buf, rec.name, 'user', rec.size);
        done = true;
      }
    } catch (e) {
      log(`Pannello ${tr.i + 1}: file salvato non disponibile (${e.message || e}), uso il predefinito`, 'warn');
    }
    if (!done) {
      try {
        const { buf, size } = await fetchDefault(tr);
        setBuffer(tr, buf, tr.cfg.name, 'default', size);
      } catch (e) {
        tr.load = 'error';
        tr.loadMsg = 'File non disponibile';
        log(`Pannello ${tr.i + 1}: impossibile caricare ${tr.cfg.file} (${e.message || e})`, 'err');
      }
    }
    renderLoad();
    render();
  }
}

function readFileAsArrayBuffer(file) {
  if (file.arrayBuffer) return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error || new Error('lettura file non riuscita'));
    fr.readAsArrayBuffer(file);
  });
}

/* Ferma con dissolvenza una traccia che sta per essere sostituita. */
async function fadeOutForReplace(tr) {
  if (tr.status !== 'playing') return;
  if (selected === tr.i) selected = null;
  fadeOut(tr, CONFIG.replaceFade);
  render();
  const waitMs = (envRemaining(tr.env, ctx.currentTime) + 0.08) * 1000;
  if (ctx.state === 'running') await sleep(waitMs);
  pauseTrack(tr);
}

async function onFileChosen(i, file) {
  const tr = tracks[i];
  if (!file) return;
  if (tr.busy) return;
  tr.busy = true;
  setFileMsg(i, `Verifica di "${file.name}" in corso…`, '');
  renderFiles();
  try {
    let bytes;
    try { bytes = await readFileAsArrayBuffer(file); }
    catch (e) { setFileMsg(i, 'Impossibile leggere il file dal telefono.', 'err'); return; }

    const forStore = bytes.slice(0);      // copia per IndexedDB (la decodifica "consuma" il buffer)
    let buf;
    try {
      buf = await decodeAudio(bytes);
      if (!buf || !(buf.duration >= 0.1)) throw new Error('durata nulla');
    } catch (e) {
      setFileMsg(i, `"${file.name}" non è riproducibile in questo browser: formato non supportato o file danneggiato. L'audio precedente è stato mantenuto.`, 'err');
      log(`Pannello ${i + 1}: decodifica fallita per "${file.name}" (${(e && e.message) || e})`, 'err');
      return;
    }

    if (tr.status === 'playing') {
      if (tr.env.kind !== 'out') {
        const ok = await ask(`Il Pannello ${i + 1} è in riproduzione.\n\nSostituire adesso l'audio con "${file.name}"?\nLa traccia verrà sfumata e fermata.`, 'SOSTITUISCI', 'ANNULLA');
        if (!ok) { setFileMsg(i, 'Sostituzione annullata. Audio precedente mantenuto.', 'warn'); return; }
      }
      await fadeOutForReplace(tr);
    }

    const old = tr.buffer;
    setBuffer(tr, buf, file.name, 'user', file.size);
    if (old) log(`Pannello ${i + 1}: buffer precedente rilasciato`);

    try {
      await idbPut(i, { name: file.name, type: file.type, size: file.size, data: forStore, savedAt: Date.now() });
      setFileMsg(i, 'Caricato e salvato sul telefono: resterà disponibile anche alla prossima apertura.', 'ok');
      requestPersistentStorage();
    } catch (e) {
      setFileMsg(i, `Caricato solo per questa sessione (salvataggio permanente non riuscito: ${(e && e.message) || e}).`, 'warn');
      log(`Pannello ${i + 1}: salvataggio IndexedDB fallito`, 'warn');
    }
  } finally {
    tr.busy = false;
    renderFiles();
    render();
    updateStorageInfo();
  }
}

async function resetToDefault(i) {
  const tr = tracks[i];
  if (tr.busy) return;
  if (tr.origin === 'default') { setFileMsg(i, 'Questo pannello usa già l\'audio predefinito.', ''); renderFiles(); return; }
  tr.busy = true;
  setFileMsg(i, 'Caricamento audio predefinito…', '');
  renderFiles();
  try {
    let res;
    try { res = await fetchDefault(tr); }
    catch (e) { setFileMsg(i, 'Audio predefinito non disponibile: ' + (e.message || e), 'err'); return; }
    if (tr.status === 'playing') {
      if (tr.env.kind !== 'out') {
        const ok = await ask(`Il Pannello ${i + 1} è in riproduzione.\n\nRipristinare adesso l'audio predefinito?\nLa traccia verrà sfumata e fermata.`, 'RIPRISTINA', 'ANNULLA');
        if (!ok) { setFileMsg(i, 'Operazione annullata.', 'warn'); return; }
      }
      await fadeOutForReplace(tr);
    }
    setBuffer(tr, res.buf, tr.cfg.name, 'default', res.size);
    try { await idbDel(i); } catch (e) { /* nulla da eliminare */ }
    setFileMsg(i, 'Ripristinato l\'audio predefinito.', 'ok');
  } finally {
    tr.busy = false;
    renderFiles();
    render();
    updateStorageInfo();
  }
}

function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().then((p) => log('Archiviazione persistente: ' + (p ? 'concessa' : 'non concessa')));
    }
  } catch (e) { /* */ }
}

/* ---------------------------------------------------------------------------
   AUDIOCONTEXT SOSPESO / INTERROTTO
   --------------------------------------------------------------------------- */
function onContextStateChange() {
  log('Stato audio: ' + ctx.state, ctx.state === 'running' ? 'info' : 'warn');
  if (!started) return;
  if (ctx.state === 'running') {
    hideBanner('ctx');
  } else if (ctx.state === 'closed') {
    showBanner('ctx', 'Il motore audio è stato chiuso dal sistema. Ricarica la pagina.', 'RICARICA', () => location.reload(), true);
  } else {
    showBanner('ctx', 'L\'audio è sospeso dal sistema (ad es. chiamata, app in background o cuffie). Le posizioni sono conservate.', 'RIPRENDI AUDIO', () => {
      kickAudio();
    }, true);
  }
  render();
}

/* ---------------------------------------------------------------------------
   KEEP-ALIVE + RILEVAMENTO INTERRUZIONI DI USCITA
   Un elemento <audio> che riproduce silenzio in loop:
   - su Android, se le cuffie Bluetooth si scollegano o un'altra app prende
     l'audio, Chrome di norma mette in pausa i media → riceviamo 'pause' e
     sfumiamo tutto, invece di continuare dall'altoparlante;
   - su iPhone aiuta l'audio Web Audio a non essere silenziato dal tasto muto.
   È un comportamento "best effort": dipende dal browser e dal telefono.
   --------------------------------------------------------------------------- */
const keepAlive = { el: null, url: null, pausingOurselves: false };

function makeSilentWavUrl(seconds, rate) {
  const n = seconds * rate;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o, s) => { for (let k = 0; k < s.length; k++) v.setUint8(o + k, s.charCodeAt(k)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

function setupKeepAlive() {
  try {
    keepAlive.url = makeSilentWavUrl(10, 8000);
    const el = new Audio();
    el.src = keepAlive.url;
    el.loop = true;
    el.preload = 'auto';
    el.setAttribute('playsinline', '');
    el.addEventListener('pause', () => {
      if (keepAlive.pausingOurselves || !started) return;
      log('Il sistema ha messo in pausa l\'uscita audio', 'warn');
      onOutputInterrupted('Il sistema ha interrotto l\'uscita audio (cuffie scollegate, chiamata o altra app).');
    });
    keepAlive.el = el;
    if ('mediaSession' in navigator && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: 'Audio Installation Controller',
        artist: 'Installazione audio',
        artwork: [{ src: 'assets/icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
      });
    }
  } catch (e) {
    log('Keep-alive non disponibile: ' + e.message, 'warn');
  }
}
function keepAlivePlay() {
  const el = keepAlive.el;
  if (!el || !el.paused) return;
  try {
    const p = el.play();
    if (p && p.catch) p.catch((e) => log('Keep-alive non avviato: ' + e.message, 'warn'));
  } catch (e) { /* */ }
}

function onOutputInterrupted(msg) {
  const anyPlaying = tracks.some((t) => t.status === 'playing' && t.env.kind !== 'out');
  if (!settings.guard || !anyPlaying) return;
  stopAll(CONFIG.outputLostFade, 'Uscita audio interrotta');
  showBanner('output', msg + ' Audio fermato per sicurezza: controlla le cuffie, poi premi un pannello per riprendere.', 'OK', () => hideBanner('output'), true);
}

if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => {
    log('Cambio dispositivi audio rilevato', 'warn');
    onOutputInterrupted('È cambiato il dispositivo di uscita audio.');
  });
}

/* ---------------------------------------------------------------------------
   SCREEN WAKE LOCK
   --------------------------------------------------------------------------- */
let wakeLock = null;
let wakeState = 'unknown';
async function requestWakeLock() {
  if (!settings.wakeLock) { releaseWakeLock(); setWakeState('off'); return; }
  if (!('wakeLock' in navigator)) { setWakeState('unsupported'); return; }
  if (document.visibilityState !== 'visible') return;
  if (wakeLock && !wakeLock.released) { setWakeState('on'); return; }
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { if (settings.wakeLock) setWakeState('released'); });
    setWakeState('on');
  } catch (e) {
    setWakeState('error', e && e.message);
  }
}
function releaseWakeLock() {
  if (wakeLock) { try { wakeLock.release(); } catch (e) { /* */ } wakeLock = null; }
}
function setWakeState(s, detail) {
  wakeState = s;
  const el = $('wake-info');
  const det = $('wake-detail');
  const map = {
    on: ['Schermo sempre acceso: attivo', ''],
    off: ['Schermo sempre acceso: disattivato nelle impostazioni', 'warn'],
    released: ['Schermo sempre acceso: sospeso (torna all\'app per riattivarlo)', 'warn'],
    unsupported: ['⚠ Questo browser non può tenere lo schermo acceso: allunga lo spegnimento automatico nelle impostazioni del telefono e tieni l\'app in primo piano.', 'warn'],
    error: ['⚠ Impossibile tenere lo schermo acceso' + (detail ? ' (' + detail + ')' : '') + ': allunga lo spegnimento automatico nelle impostazioni del telefono.', 'warn'],
    unknown: ['', ''],
  };
  const [txt, cls] = map[s] || map.unknown;
  setText(el, txt);
  el.className = 'wake-info' + (cls ? ' ' + cls : '');
  setText(det, txt);
  if (s !== 'unknown') log('Wake Lock: ' + s + (detail ? ' (' + detail + ')' : ''), s === 'on' ? 'info' : 'warn');
}

/* ---------------------------------------------------------------------------
   INTERFACCIA
   --------------------------------------------------------------------------- */
const panelEls = Array.from(document.querySelectorAll('.panel')).map((el) => ({
  el,
  state: el.querySelector('.state'),
  name: el.querySelector('.name'),
  time: el.querySelector('.time'),
  level: el.querySelector('.level i'),
  prog: el.querySelector('.prog'),
}));

function trackStateLabel(tr) {
  if (tr.busy) return 'SOSTITUZIONE…';
  if (tr.load === 'loading') return 'CARICAMENTO…';
  if (tr.load === 'error') return 'ERRORE FILE';
  switch (tr.status) {
    case 'playing': {
      if (!ctx || ctx.state !== 'running') return 'SOSPESA';
      const done = envRemaining(tr.env, ctx.currentTime) <= 0;
      if (tr.env.kind === 'in' && !done) return 'IN ENTRATA';
      if (tr.env.kind === 'out') return 'IN USCITA';
      return 'IN RIPRODUZIONE';
    }
    case 'paused': return 'IN PAUSA';
    case 'ended': return 'TERMINATA';
    default: return 'PRONTA';
  }
}

function render() {
  const now = ctx ? ctx.currentTime : 0;
  for (const tr of tracks) {
    const p = panelEls[tr.i];
    p.el.classList.toggle('selected', selected === tr.i);
    p.el.classList.toggle('unavailable', !tr.buffer || tr.busy);
    setText(p.state, trackStateLabel(tr));
    setText(p.name, tr.load === 'error' ? tr.loadMsg : tr.name);
    const dur = tr.buffer ? tr.buffer.duration : 0;
    const pos = ctx ? positionOf(tr) : 0;
    let timeTxt = '';
    if (tr.buffer) {
      if (tr.status === 'ended') timeTxt = `fine · ${fmt(dur)}`;
      else timeTxt = `${fmt(pos)} / ${fmt(dur)}`;
    } else if (tr.load === 'loading') timeTxt = 'attendere…';
    setText(p.time, timeTxt);
    const lvl = ctx ? envValue(tr.env, now) : 0;
    const lvlPct = (tr.status === 'playing' ? Math.round(lvl * 100) : 0) + '%';
    if (p.level.style.height !== lvlPct) p.level.style.height = lvlPct;
    const progPct = (dur ? clamp(pos / dur, 0, 1) * 100 : 0).toFixed(1) + '%';
    if (p.prog.style.width !== progPct) p.prog.style.width = progPct;
  }
  renderStatus(now);
}

function renderStatus(now) {
  const box = $('status');
  let text = 'PRONTO · premi un pannello';
  let cls = '';
  let fade = null;

  if (!ctx) {
    text = 'AUDIO NON DISPONIBILE'; cls = 'alert';
  } else if (started && ctx.state !== 'running') {
    text = 'AUDIO SOSPESO'; cls = 'alert';
  } else {
    const incoming = selected !== null ? tracks[selected] : null;
    const outgoing = tracks.filter((t) => t.status === 'playing' && t.env.kind === 'out' && envRemaining(t.env, now) > 0);
    const inFading = incoming && incoming.status === 'playing' && incoming.env.kind === 'in' && envRemaining(incoming.env, now) > 0;

    if (inFading) {
      const from = outgoing.map((t) => t.i + 1).join('+');
      text = `CROSSFADE ${from ? from + ' → ' : '→ '}${incoming.i + 1}`;
      cls = 'fading';
      fade = envProgress(incoming.env, now);
    } else if (selected === null && outgoing.length) {
      text = 'DISSOLVENZA STOP';
      cls = 'fading';
      fade = Math.max(...outgoing.map((t) => envProgress(t.env, now)));
    } else if (incoming && incoming.status === 'playing') {
      text = `IN RIPRODUZIONE · PANNELLO ${incoming.i + 1}`;
      cls = 'playing';
    } else if (incoming && incoming.status === 'ended') {
      text = `PANNELLO ${incoming.i + 1} TERMINATO`;
    } else if (tracks.some((t) => t.status === 'paused')) {
      text = 'FERMO · posizioni conservate';
    }
  }
  setText($('status-text'), text);
  box.className = 'status' + (cls ? ' ' + cls : '');
  const bar = $('fade-bar');
  if (fade === null) { if (!bar.hidden) bar.hidden = true; }
  else {
    if (bar.hidden) bar.hidden = false;
    $('fade-fill').style.width = Math.round(fade * 100) + '%';
  }
}
    /* Effetto "decodifica": simboli casuali che si trasformano in una parola */
function hackReveal(el, word) {
  if (el.dataset.done === word) return;       // già mostrata: non ripetere
  el.dataset.done = word;
  const simboli = '!<>-_/\\[]{}=+*^?#01';
  const lettere = word.split('');
  let frame = 0;
  const fine = 8 + lettere.length * 4;
  clearInterval(el._timer);
  el._timer = setInterval(() => {
    frame++;
    let testo = '';
    lettere.forEach((ch, i) => {
      if (frame > 8 + i * 4) testo += ch;
      else testo += simboli[Math.floor(Math.random() * simboli.length)];
    });
    el.textContent = testo.split('').join(' ');
    if (frame >= fine) clearInterval(el._timer);
  }, 50);
}

function renderLoad() {
  for (const tr of tracks) {
    const b = document.querySelector(`[data-load="${tr.i}"]`);
    if (!b) continue;
    if (tr.load === 'ready') { b.className = 'ok'; hackReveal(b, 'pronto'); }
    else if (tr.load === 'error') { b.className = 'err'; hackReveal(b, 'errore'); }
   else { b.className = 'loading'; setText(b, Array.from({length: 6}, () => '!<>-_/[]{}=+*^?#01'[Math.floor(Math.random() * 18)]).join(' ')); }
  }
}

/* --- banner --- */
let bannerKind = null;
let bannerAction = null;
let flashTimer = null;
function showBanner(kind, text, btnLabel, action, isError) {
  bannerKind = kind;
  bannerAction = action || null;
  setText($('banner-text'), text);
  setText($('banner-btn'), btnLabel || 'OK');
  $('banner').classList.toggle('err', !!isError);
  $('banner').hidden = false;
}
function hideBanner(kind) {
  if (kind && bannerKind !== kind) return;
  $('banner').hidden = true;
  bannerKind = null;
  bannerAction = null;
}
function flashBanner(text) {
  showBanner('flash', text, 'OK', () => hideBanner('flash'), false);
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => hideBanner('flash'), 3500);
}

/* --- finestra di conferma --- */
function ask(text, okLabel, cancelLabel) {
  return new Promise((resolve) => {
    const m = $('modal');
    setText($('modal-text'), text);
    setText($('modal-ok'), okLabel || 'CONFERMA');
    setText($('modal-cancel'), cancelLabel || 'ANNULLA');
    m.hidden = false;
    const done = (v) => {
      m.hidden = true;
      $('modal-ok').onclick = null;
      $('modal-cancel').onclick = null;
      resolve(v);
    };
    $('modal-ok').onclick = () => done(true);
    $('modal-cancel').onclick = () => done(false);
  });
}

/* --- impostazioni --- */
const fileMsgs = ['', '', ''];
const fileMsgCls = ['', '', ''];
function setFileMsg(i, msg, cls) { fileMsgs[i] = msg; fileMsgCls[i] = cls || ''; }

function renderSettings() {
  setText($('out-crossfade'), settings.crossfade.toFixed(1) + ' s');
  setText($('out-stopFade'), settings.stopFade.toFixed(1) + ' s');
  for (let i = 0; i < 3; i++) {
    const pct = Math.round(settings.volumes[i] * 100);
    $('vol-' + i).value = String(pct);
    setText($('out-vol-' + i), pct + '%');
  }
  $('opt-wake').checked = settings.wakeLock;
  $('opt-guard').checked = settings.guard;
  renderFiles();
  renderLog();
  updateStorageInfo();
}

function renderFiles() {
  document.querySelectorAll('.file-card').forEach((card) => {
    const i = Number(card.dataset.filePanel);
    const tr = tracks[i];
    let nameTxt = '—';
    let meta = '';
    if (tr.load === 'loading') nameTxt = 'Caricamento…';
    else if (tr.load === 'error' && !tr.buffer) nameTxt = 'Nessun file valido';
    else if (tr.buffer) {
      nameTxt = tr.name;
      meta = (tr.origin === 'user' ? 'Caricato dal telefono' : 'Audio predefinito dell\'app') +
        ` · ${fmt(tr.buffer.duration)}` + (tr.fileSize ? ` · ${fmtBytes(tr.fileSize)}` : '');
    }
    setText(card.querySelector('.file-name'), nameTxt);
    setText(card.querySelector('.file-meta'), meta);
    const msg = card.querySelector('.file-msg');
    setText(msg, fileMsgs[i]);
    msg.className = 'file-msg' + (fileMsgCls[i] ? ' ' + fileMsgCls[i] : '');
    card.querySelector('.btn-load').disabled = tr.busy || !ctx;
    card.querySelector('.btn-reset').disabled = tr.busy || tr.origin === 'default';
  });
}

function renderLog() {
  const ol = $('log');
  ol.innerHTML = '';
  for (const e of logEntries.slice(0, 40)) {
    const li = document.createElement('li');
    li.textContent = e.t + '  ' + e.msg;
    if (e.level !== 'info') li.className = e.level;
    ol.appendChild(li);
  }
}

function updateStorageInfo() {
  const el = $('storage-info');
  try {
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then((est) => {
        setText(el, `Spazio usato dall'app sul telefono: ${fmtBytes(est.usage)} su ${fmtBytes(est.quota)} disponibili.`);
      }).catch(() => setText(el, ''));
    }
  } catch (e) { /* */ }
}

/* ---------------------------------------------------------------------------
   EVENTI
   --------------------------------------------------------------------------- */
function bindUI() {
  // Avvio (primo gesto: sblocca l'audio)
  $('btn-start').addEventListener('click', () => {
    if (!ctx) {
      try { createAudioContext(); } catch (e) { showFatal(e.message); return; }
    }
    // Tutto sincrono dentro il gesto: resume, sblocco iOS, keep-alive.
    const p = ctx.resume();
    try {
      const b = ctx.createBuffer(1, 1, ctx.sampleRate);
      const s = ctx.createBufferSource();
      s.buffer = b; s.connect(ctx.destination); s.start(0);
    } catch (e) { /* */ }
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* */ }
    keepAlivePlay();
    started = true;
    $('start').hidden = true;
    $('app').hidden = false;
    requestWakeLock();
    if (p && p.then) {
      p.then(() => log('Audio attivato'))
        .catch((e) => { log('Attivazione audio non riuscita: ' + e.message, 'err'); onContextStateChange(); });
    }
    if (ctx.state !== 'running') setTimeout(() => { if (ctx.state !== 'running') onContextStateChange(); }, 1200);
    render();
  });

  panelEls.forEach((p, i) => p.el.addEventListener('click', () => selectPanel(i)));
  $('btn-stop').addEventListener('click', () => {
    vibrate(30);
    const any = stopAll(undefined, 'STOP generale');
    if (!any) flashBanner('Nessuna traccia in riproduzione.');
  });
  $('banner-btn').addEventListener('click', () => {
    const a = bannerAction;
    if (a) a(); else hideBanner();
  });

  // Impostazioni
  $('btn-settings').addEventListener('click', () => { renderSettings(); $('settings').hidden = false; });
     $('btn-reset-all').addEventListener('click', resetAllTracks);
  $('btn-close-settings').addEventListener('click', () => { $('settings').hidden = true; render(); });
  document.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
    const key = b.dataset.step;
    const v = Math.round((settings[key] + Number(b.dataset.delta)) / CONFIG.fadeStep) * CONFIG.fadeStep;
    settings[key] = clamp(v, CONFIG.fadeMin, CONFIG.fadeMax);
    saveSettings();
    renderSettings();
    log(`${key === 'crossfade' ? 'Crossfade' : 'Dissolvenza STOP'} impostato a ${settings[key].toFixed(1)} s`);
  }));
  document.querySelectorAll('[data-vol]').forEach((inp) => inp.addEventListener('input', () => {
    const i = Number(inp.dataset.vol);
    setTrackVolume(i, Number(inp.value) / 100);
    setText($('out-vol-' + i), inp.value + '%');
  }));
  $('opt-wake').addEventListener('change', (e) => { settings.wakeLock = e.target.checked; saveSettings(); requestWakeLock(); });
  $('opt-guard').addEventListener('change', (e) => { settings.guard = e.target.checked; saveSettings(); log('Protezione uscita audio: ' + (settings.guard ? 'attiva' : 'disattiva')); });

  document.querySelectorAll('.file-card').forEach((card) => {
    const i = Number(card.dataset.filePanel);
    const input = card.querySelector('.file-input');
    card.querySelector('.btn-load').addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const f = input.files && input.files[0];
      input.value = '';
      onFileChosen(i, f);
    });
    card.querySelector('.btn-reset').addEventListener('click', () => resetToDefault(i));
  });

  // Ritorno in primo piano: riattiva wake lock e audio se possibile
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      requestWakeLock();
      if (started && ctx && ctx.state !== 'running' && ctx.state !== 'closed') {
        ctx.resume().catch(() => { /* serve un tocco: il banner lo chiede */ });
      }
      render();
    } else {
      log('App in background', 'warn');
    }
  });

  window.addEventListener('error', (e) => log('Errore: ' + (e.message || e), 'err'));
  window.addEventListener('unhandledrejection', (e) => log('Errore: ' + ((e.reason && e.reason.message) || e.reason), 'err'));
}

function showFatal(msg) {
  const el = $('fatal');
  el.textContent = msg;
  el.hidden = false;
  $('btn-start').disabled = true;
  log(msg, 'err');
}

/* ---------------------------------------------------------------------------
   AVVIO
   --------------------------------------------------------------------------- */
function init() {
  loadSettings();
  setText($('app-version'), CONFIG.version);
  if (isIOS) $('ios-note').hidden = false;
     $('ios-note').addEventListener('click', () => { $('ios-note').hidden = true; });
  bindUI();
  setupKeepAlive();

  try {
    // Il contesto può essere creato prima del gesto (resta sospeso) per decodificare in anticipo.
    createAudioContext();
  } catch (e) {
    showFatal(e.message + ' Usa una versione aggiornata di Chrome (Android) o Safari (iPhone).');
    return;
  }
  loadInitialTracks().then(() => log('Caricamento iniziale completato'));

  setInterval(() => { housekeeping(); if (started && !document.hidden) render(); }, CONFIG.uiTickMs);

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('service-worker.js')
      .then(() => log('Service worker registrato (funzionamento offline)'))
      .catch((e) => log('Service worker non registrato: ' + e.message, 'warn'));
  }
}

/* Interfaccia di diagnostica (console del browser / test automatici) */
window.AIC = {
  get ctx() { return ctx; },
  get selected() { return selected; },
  get master() { return master; },
  keepAlive,
  tracks,
  settings,
  selectPanel,
  stopAll,
  positionOf,
  currentGain,
  envValue,
  logEntries,
};

init();
/* =====================================================================
   EASTER EGG — parte quando si scorre fino in fondo alle impostazioni
   ===================================================================== */
(function () {
  const FRASE = "L'ECOLOGIA SENZA LOTTA DI CLASSE È GIARDINAGGIO\n- Chico Mendes";
  const trigger = document.getElementById('egg-trigger');
  const root = document.querySelector('#settings .sheet-body');
  if (!trigger || !root || !('IntersectionObserver' in window)) return;

  let playing = false;
  let armed = true;
  new IntersectionObserver((entries) => {
    const visible = entries[0].isIntersecting;
    if (visible && armed && !playing) { armed = false; playEgg(); }
    if (!visible) armed = true;           // si riattiva risalendo e riscendendo
  }, { root: root, threshold: 1 }).observe(trigger);

  function playEgg() {
    playing = true;
    const box = document.createElement('div');
    box.id = 'egg';
    box.innerHTML = `
      <svg class="egg-svg" viewBox="0 -70 200 350" aria-hidden="true">
        <defs>
          <clipPath id="egg-clip">
            <path d="M88 60H112V105C112 120 140 125 140 145V262Q140 272 130 272H70Q60 272 60 262V145C60 125 88 120 88 105Z"/>
          </clipPath>
        </defs>
        <g clip-path="url(#egg-clip)">
          <rect class="egg-liquid" x="55" y="128" width="90" height="148" fill="#D98A1C"/>
        </g>
        <path d="M88 60H112V105C112 120 140 125 140 145V262Q140 272 130 272H70Q60 272 60 262V145C60 125 88 120 88 105Z"
              fill="rgba(200,230,255,.12)" stroke="#CFE8FF" stroke-width="3" stroke-linejoin="round"/>
        <g class="egg-rag">
          <path d="M94 80L94 30L87 12L97 21L101 4L105 21L114 10L106 32L106 80Z" fill="#EFE6D2" stroke="#B9A98A" stroke-width="1.5"/>
        </g>
        <g class="egg-flame-grow"><g class="egg-flame-ign"><g class="egg-flame-flk">
          <path d="M101 -58C118 -30 124 -10 101 12C78 -10 84 -30 101 -58Z" fill="#FF6A00"/>
          <path d="M101 -32C111 -16 113 -4 101 8C89 -4 91 -16 101 -32Z" fill="#FFD23F"/>
        </g></g></g>
      </svg>
      <div class="egg-boom"></div>
      <div class="egg-text"></div>`;
    document.body.appendChild(box);
    const txt = box.querySelector('.egg-text');
    setTimeout(() => { box.classList.add('txt'); scramble(txt, FRASE); }, 4600);
    setTimeout(() => { box.remove(); playing = false; }, 10600);
  }

  function scramble(el, frase) {
    const simboli = '!<>-_/\\[]{}=+*^?#01';
    let frame = 0;
    const timer = setInterval(() => {
      frame++;
      let out = '';
      for (let i = 0; i < frase.length; i++) {
        if (frase[i] === ' ' || frase[i] === '\n' || frame * 2 > 6 + i) out += frase[i];
        else out += simboli[Math.floor(Math.random() * simboli.length)];
      }
      el.textContent = out;
      if (frame * 2 > 6 + frase.length) clearInterval(timer);
    }, 40);
  }
})();
