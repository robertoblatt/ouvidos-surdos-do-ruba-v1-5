/* ==========================================================
   audio-engine.js  |  Ouvidos Surdos do Ruba v2
   Web Audio API nativa, sem bibliotecas.

   Grafo (igual ao vivo e no OfflineAudioContext):

     fonte -> [voz] -> input (barramento único)
                         |-> gOrig ---------------------------\
                         |-> filtro -> compensação -> gColor --+-> master -> saída

   A/B = crossfade de 10 ms entre gOrig e gColor (setTargetAtTime).
   "Original" não passa por nenhum filtro (bypass limpo).
   ========================================================== */
'use strict';

(function (global) {
  // setTargetAtTime: com constante de tempo de ~3,3 ms o ganho chega a ~95% em 10 ms.
  const TC = 0.010 / 3;

  const BPM = 92;
  const BEAT = 60 / BPM;
  const LOOP_LEN = 16 * BEAT; // 4 compassos de 4 tempos
  const MAX_EXPORT_FILE_SECONDS = 30;

  const DEFAULT_PARAMS = { type: 'peaking', freq: 1000, gain: 0, q: 1 };

  // Progressão Am - F - C - G
  const CHORDS = [
    { bass: 45, tri: [57, 60, 64] },
    { bass: 41, tri: [53, 57, 60] },
    { bass: 48, tri: [55, 60, 64] },
    { bass: 43, tri: [55, 59, 62] }
  ];

  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const dbToLin = (d) => Math.pow(10, d / 20);
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  /* ---------- Padrões musicais (b = tempo dentro do compasso, d = duração em tempos) ---------- */
  const PATTERNS = {
    piano(c) {
      return [
        { b: 0, n: [c.bass], d: 3.5, v: 0.9 },
        { b: 0, n: c.tri, d: 1.4, v: 0.7 },
        { b: 1.5, n: c.tri, d: 0.9, v: 0.55 },
        { b: 2.5, n: c.tri, d: 0.9, v: 0.6 },
        { b: 3, n: [c.tri[2] + 12], d: 1, v: 0.65 }
      ];
    },
    guitarra(c) {
      const out = [];
      for (let i = 0; i < 8; i++) {
        const strong = i % 4 === 0;
        out.push({ b: i * 0.5, n: [c.bass + 12, c.bass + 19], d: strong ? 0.9 : 0.35, v: strong ? 1 : 0.7 });
      }
      return out;
    },
    violao(c) {
      const voices = [c.bass, c.tri[0], c.tri[1], c.tri[2]];
      const seq = [0, 2, 3, 2, 1, 3, 2, 3];
      return seq.map((k, i) => ({ b: i * 0.5, n: [voices[k]], d: 1.6, v: i % 2 ? 0.55 : 0.85 }));
    }
  };

  /* ---------- Vozes ---------- */
  let distCurveCache = null;
  function distCurve() {
    if (!distCurveCache) {
      const n = 1024, k = 30;
      distCurveCache = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * 2 - 1;
        distCurveCache[i] = Math.tanh(k * x) / Math.tanh(k);
      }
    }
    return distCurveCache;
  }

  // Karplus-Strong com gerador pseudoaleatório fixo (renders idênticos em A e B).
  const ksCache = new Map();
  function ksBuffer(ctx, midi) {
    const key = ctx.sampleRate + ':' + midi;
    if (ksCache.has(key)) return ksCache.get(key);
    const sr = ctx.sampleRate;
    const N = Math.max(2, Math.round(sr / mtof(midi)));
    const len = Math.floor(sr * 2.4);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    let s = (midi * 2654435761) >>> 0;
    const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    let prev = 0;
    for (let i = 0; i < N; i++) { const x = rnd() * 2 - 1; prev = 0.6 * x + 0.4 * prev; d[i] = prev; }
    d[N] = d[0] * 0.99;
    for (let i = N + 1; i < len; i++) d[i] = 0.4985 * (d[i - N] + d[i - N - 1]);
    ksCache.set(key, buf);
    return buf;
  }

  const VOICES = {
    piano(ctx, dest, t, m, dur, v) {
      const f = mtof(m);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = Math.min(9000, f * 8);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(v * 0.22, t + 0.006);
      g.gain.setTargetAtTime(0, t + dur, 0.25);
      [['triangle', 1, 1], ['sine', 2, 0.45], ['sine', 3, 0.2], ['sine', 4, 0.1]].forEach(([wave, k, a], i) => {
        const o = ctx.createOscillator();
        const og = ctx.createGain();
        o.type = wave;
        o.frequency.value = f * k;
        og.gain.setValueAtTime(a, t);
        og.gain.exponentialRampToValueAtTime(0.001, t + 1.8 / (i + 1) + dur * 0.5);
        o.connect(og).connect(lp);
        o.start(t);
        o.stop(t + dur + 2.2);
      });
      lp.connect(g).connect(dest);
    },

    guitarra(ctx, dest, t, m, dur, v) {
      const f = mtof(m);
      const pre = ctx.createGain();
      pre.gain.value = 0.5;
      const ws = ctx.createWaveShaper();
      ws.curve = distCurve();
      ws.oversample = '4x';
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 2;
      lp.frequency.setValueAtTime(3200, t);
      lp.frequency.exponentialRampToValueAtTime(1100, t + Math.max(dur, 0.1));
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(v * 0.2, t + 0.004);
      g.gain.setValueAtTime(v * 0.2, t + dur);
      g.gain.setTargetAtTime(0, t + dur, 0.04);
      [-6, 6].forEach((det) => {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.detune.value = det;
        o.connect(pre);
        o.start(t);
        o.stop(t + dur + 0.5);
      });
      pre.connect(ws).connect(lp).connect(g).connect(dest);
    },

    violao(ctx, dest, t, m, dur, v) {
      const s = ctx.createBufferSource();
      s.buffer = ksBuffer(ctx, m);
      const g = ctx.createGain();
      g.gain.setValueAtTime(v * 0.7, t);
      g.gain.setTargetAtTime(0, t + dur, 0.12);
      s.connect(g).connect(dest);
      s.start(t);
      s.stop(t + dur + 0.9);
    }
  };

  function scheduleLoop(ctx, dest, t0, name) {
    for (let bar = 0; bar < 4; bar++) {
      PATTERNS[name](CHORDS[bar]).forEach((e) => {
        e.n.forEach((m) => VOICES[name](ctx, dest, t0 + (bar * 4 + e.b) * BEAT, m, e.d * BEAT, e.v));
      });
    }
  }

  /* ---------- Filtro, curva e compensação ---------- */
  function logFreqs(n) {
    const f = new Float32Array(n);
    const lo = Math.log10(20), hi = Math.log10(20000);
    for (let i = 0; i < n; i++) f[i] = Math.pow(10, lo + ((hi - lo) * i) / (n - 1));
    return f;
  }

  function setFilter(f, p) {
    f.type = p.type;
    f.frequency.value = p.freq;
    f.gain.value = p.gain;
    f.Q.value = p.q;
  }

  // Magnitude linear do filtro via BiquadFilterNode.getFrequencyResponse()
  function magnitude(ctx, p, freqs) {
    const f = ctx.createBiquadFilter();
    setFilter(f, p);
    const mag = new Float32Array(freqs.length);
    const phase = new Float32Array(freqs.length);
    f.getFrequencyResponse(freqs, mag, phase);
    return mag;
  }

  let helper = null;
  function helperCtx() {
    if (E.ctx) return E.ctx;
    if (!helper) helper = new OfflineAudioContext(1, 1, 44100);
    return helper;
  }

  // Compensação: média de energia em bandas igualmente espaçadas em log (equivale a ruído rosa).
  function compensationDb(p, ctx) {
    const mag = magnitude(ctx || helperCtx(), p, logFreqs(256));
    let e = 0;
    for (let i = 0; i < mag.length; i++) e += mag[i] * mag[i];
    return clamp(-10 * Math.log10(e / mag.length), -12, 12);
  }

  function curve(p, n) {
    const freqs = logFreqs(n || 300);
    const mag = magnitude(helperCtx(), p, freqs);
    const db = new Float32Array(freqs.length);
    for (let i = 0; i < mag.length; i++) db[i] = 20 * Math.log10(Math.max(mag[i], 1e-6));
    return { freqs, db };
  }

  /* ---------- Grafo ---------- */
  function buildGraph(c, p, mode) {
    const input = c.createGain();
    const gO = c.createGain();
    const gC = c.createGain();
    const f = c.createBiquadFilter();
    const comp = c.createGain();
    const master = c.createGain();
    master.gain.value = 0.8;
    setFilter(f, p);
    comp.gain.value = dbToLin(compensationDb(p, c));
    gO.gain.value = mode === 'original' ? 1 : 0;
    gC.gain.value = mode === 'original' ? 0 : 1;
    input.connect(gO).connect(master);
    input.connect(f);
    f.connect(comp).connect(gC).connect(master);
    return { input, gO, gC, f, comp, master };
  }

  /* ---------- Estado ao vivo ---------- */
  const E = {
    ctx: null, g: null, mode: 'original', params: DEFAULT_PARAMS,
    srcName: 'piano', fileBuf: null, fileName: '',
    playing: false, voice: null, fileNode: null, timer: null, nextT: 0, colorTimer: null
  };

  async function ensure() {
    if (!E.ctx) {
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) throw new Error('Este navegador não suporta Web Audio API.');
      E.ctx = new AC();
      E.g = buildGraph(E.ctx, E.params, E.mode);
      E.g.master.connect(E.ctx.destination);
    }
    if (E.ctx.state === 'suspended') await E.ctx.resume();
    return E.ctx;
  }

  function setMode(mode) {
    E.mode = mode === 'colorido' ? 'colorido' : 'original';
    if (!E.g) return;
    const t = E.ctx.currentTime;
    E.g.gO.gain.setTargetAtTime(E.mode === 'original' ? 1 : 0, t, TC);
    E.g.gC.gain.setTargetAtTime(E.mode === 'original' ? 0 : 1, t, TC);
  }

  function setColoration(p) {
    E.params = { type: p.type, freq: p.freq, gain: p.gain, q: p.q };
    if (!E.g) return;
    // Silencia o ramo colorido por 10 ms, troca o filtro e volta (evita click na troca de tipo).
    clearTimeout(E.colorTimer);
    E.g.gC.gain.setTargetAtTime(0, E.ctx.currentTime, TC);
    E.colorTimer = setTimeout(() => {
      setFilter(E.g.f, E.params);
      E.g.comp.gain.value = dbToLin(compensationDb(E.params, E.ctx));
      setMode(E.mode);
    }, 40);
  }

  function stopVoice() {
    clearInterval(E.timer);
    E.timer = null;
    const v = E.voice, fn = E.fileNode;
    E.voice = null;
    E.fileNode = null;
    if (v && E.ctx) {
      const now = E.ctx.currentTime;
      v.gain.cancelScheduledValues(now);
      v.gain.setTargetAtTime(0, now, 0.01);
      if (fn) { try { fn.stop(now + 0.1); } catch (e) { /* já parado */ } }
      setTimeout(() => { try { v.disconnect(); } catch (e) { /* ok */ } }, 200);
    }
  }

  async function start() {
    const c = await ensure();
    if (E.srcName === 'file' && !E.fileBuf) throw new Error('Carregue um arquivo de áudio primeiro.');
    stopVoice();
    const v = c.createGain();
    v.connect(E.g.input);
    E.voice = v;
    E.playing = true;
    if (E.srcName === 'file') {
      const s = c.createBufferSource();
      s.buffer = E.fileBuf;
      s.loop = true;
      s.connect(v);
      s.start();
      E.fileNode = s;
    } else {
      const name = E.srcName;
      E.nextT = c.currentTime + 0.08;
      const tick = () => {
        if (E.voice !== v) return;
        while (E.nextT < c.currentTime + 1) {
          scheduleLoop(c, v, E.nextT, name);
          E.nextT += LOOP_LEN;
        }
      };
      tick();
      E.timer = setInterval(tick, 250);
    }
  }

  function stop() {
    E.playing = false;
    stopVoice();
  }

  function setSource(name) {
    E.srcName = name;
    if (E.playing) start().catch(() => stop());
  }

  async function loadFile(file) {
    if (!/\.(mp3|flac|wav)$/i.test(file.name)) throw new Error('Formato não suportado. Use .mp3, .flac ou .wav.');
    const c = await ensure();
    const data = await file.arrayBuffer();
    let buf;
    try { buf = await c.decodeAudioData(data); }
    catch (e) { throw new Error('Não foi possível decodificar este arquivo neste navegador.'); }
    E.fileBuf = buf;
    E.fileName = file.name;
    if (E.playing && E.srcName === 'file') start().catch(() => stop());
    return { name: file.name, duration: buf.duration };
  }

  /* ---------- Exportação A/B ---------- */
  function encodeWav(ab) {
    const ch = ab.numberOfChannels, len = ab.length, sr = ab.sampleRate;
    const bytes = len * ch * 2;
    const buf = new ArrayBuffer(44 + bytes);
    const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); w(8, 'WAVE');
    w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, bytes, true);
    const data = [];
    for (let c = 0; c < ch; c++) data.push(ab.getChannelData(c));
    let o = 44;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < ch; c++) {
        const s = clamp(data[c][i], -1, 1);
        v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        o += 2;
      }
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  async function exportAB() {
    const OAC = global.OfflineAudioContext || global.webkitOfflineAudioContext;
    if (!OAC) throw new Error('OfflineAudioContext não suportado.');
    const rate = 44100;
    const isFile = E.srcName === 'file';
    if (isFile && !E.fileBuf) throw new Error('Carregue um arquivo de áudio primeiro.');
    const dur = isFile ? Math.min(E.fileBuf.duration, MAX_EXPORT_FILE_SECONDS) : LOOP_LEN + 1.5;
    const params = E.params;
    const name = E.srcName;
    const fileBuf = E.fileBuf;

    async function render(mode) {
      const oc = new OAC(2, Math.ceil(dur * rate), rate);
      const g = buildGraph(oc, params, mode);
      g.master.connect(oc.destination);
      if (isFile) {
        const s = oc.createBufferSource();
        s.buffer = fileBuf;
        s.connect(g.input);
        s.start(0);
      } else {
        scheduleLoop(oc, g.input, 0.05, name);
      }
      return encodeWav(await oc.startRendering());
    }
    const original = await render('original');
    const colorido = await render('colorido');
    return { original, colorido };
  }

  /* ---------- Texto do EQ ---------- */
  function eqText(p) {
    const comp = compensationDb(p);
    const sign = (x) => (x >= 0 ? '+' : '') + x.toFixed(1);
    const shelf = p.type !== 'peaking';
    return [
      'Ouvidos Surdos do Ruba v2 - coloração aplicada ao "Colorido"',
      '',
      'Tipo de filtro: ' + p.type,
      'Frequência: ' + p.freq + ' Hz',
      'Ganho: ' + sign(p.gain) + ' dB',
      'Q: ' + p.q.toFixed(2) + (shelf ? ' (ignorado por filtros shelf no Web Audio)' : ''),
      'Compensação de volume: ' + sign(comp) + ' dB',
      ''
    ].join('\n');
  }

  global.AudioEngine = {
    ensure, start, stop, setSource, setMode, setColoration, loadFile, exportAB,
    curve, eqText, compensationDb,
    getMode: () => E.mode,
    isPlaying: () => E.playing,
    hasFile: () => !!E.fileBuf,
    getSource: () => E.srcName
  };
})(window);
