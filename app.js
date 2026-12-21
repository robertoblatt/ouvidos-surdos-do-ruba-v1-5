/* ==========================================================
   app.js  |  Ouvidos Surdos do Ruba v2
   Roteador por hash + Seção 1 (#/percepcao)
   ========================================================== */
'use strict';

(function () {
  const app = document.getElementById('app');
  const cleanups = [];

  /* ---------- Utilidades ---------- */
  function shuffle(arr) { // Fisher-Yates
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  const sign = (x) => (x >= 0 ? '+' : '') + x.toFixed(1);
  const fmtHz = (f) => (f >= 1000 ? (f / 1000) + ' kHz' : f + ' Hz');
  const TYPE_NAMES = { peaking: 'Peaking (sino)', lowshelf: 'Low shelf', highshelf: 'High shelf' };

  /* ---------- Colorações possíveis ---------- */
  const COLORATIONS = [
    { label: 'Graves reforçados (low shelf em 100 Hz)', type: 'lowshelf', freq: 100, gain: 6, q: 0.71 },
    { label: 'Graves magros (low shelf cortado em 120 Hz)', type: 'lowshelf', freq: 120, gain: -9, q: 0.71 },
    { label: 'Embolado nos graves-médios (pico em 250 Hz)', type: 'peaking', freq: 250, gain: 5, q: 1.2 },
    { label: 'Médios ocos (corte em 500 Hz)', type: 'peaking', freq: 500, gain: -6, q: 1 },
    { label: 'Som nasal de telefone (pico em 1 kHz)', type: 'peaking', freq: 1000, gain: 5, q: 1.4 },
    { label: 'Presença agressiva (pico em 3 kHz)', type: 'peaking', freq: 3000, gain: 6, q: 1.2 },
    { label: 'Brilho e ar (high shelf em 6 kHz)', type: 'highshelf', freq: 6000, gain: 6, q: 0.71 },
    { label: 'Abafado (high shelf cortado em 6 kHz)', type: 'highshelf', freq: 6000, gain: -8, q: 0.71 }
  ];

  /* ---------- Estado da Seção 1 ---------- */
  const round = { col: null, options: [], answered: false };

  function newRound() {
    const pool = COLORATIONS.filter((c) => c !== round.col);
    const col = pool[Math.floor(Math.random() * pool.length)];
    const distractors = shuffle(COLORATIONS.filter((c) => c !== col)).slice(0, 3);
    round.col = col;
    round.options = shuffle([col].concat(distractors));
    round.answered = false;
    AudioEngine.setColoration(col);
  }

  /* ---------- Seção 1: Percepção ---------- */
  function renderPercepcao(root) {
    root.innerHTML = `
      <section class="panel">
        <h1>Percepção</h1>
        <p class="lead">Ouça o mesmo trecho em dois estados, Original e Colorido, e descubra qual coloração de equalização foi aplicada.</p>
      </section>

      <section class="panel" aria-labelledby="h-fonte">
        <h2 id="h-fonte">Fonte de áudio</h2>
        <div class="row">
          <label for="src">Fonte</label>
          <select id="src">
            <option value="piano">Piano</option>
            <option value="guitarra">Guitarra</option>
            <option value="violao">Violão</option>
            <option value="file">Arquivo local (.mp3, .flac, .wav)</option>
          </select>
          <input id="file" type="file" accept=".mp3,.flac,.wav,audio/mpeg,audio/flac,audio/wav" aria-label="Escolher arquivo de áudio" hidden>
        </div>
        <p id="fileInfo" class="muted" role="status"></p>
        <button id="play" class="btn primary" type="button">Tocar</button>
      </section>

      <section class="panel" aria-labelledby="h-ab">
        <h2 id="h-ab">Compare</h2>
        <div class="ab" role="group" aria-label="Alternar entre Original e Colorido">
          <button type="button" data-mode="original" aria-pressed="true"><span class="tag">A</span>Original<small>Sem filtro</small></button>
          <button type="button" data-mode="colorido" aria-pressed="false"><span class="tag">B</span>Colorido<small>Com a coloração sorteada</small></button>
        </div>
        <p class="muted">Atalhos: tecla A para Original, tecla B para Colorido. A troca leva 10 ms, sem estalos.</p>
      </section>

      <section class="panel" aria-labelledby="h-quiz">
        <h2 id="h-quiz">Qual coloração foi aplicada ao Colorido?</h2>
        <div id="options" class="options"></div>
        <p id="feedback" class="feedback" role="status"></p>
        <button id="again" class="btn" type="button">Nova rodada</button>
      </section>

      <section class="panel" id="reveal" hidden aria-labelledby="h-curva">
        <h2 id="h-curva">Curva do filtro</h2>
        <div class="plot-wrap"><canvas id="plot" role="img" aria-label="Resposta em frequência do filtro aplicado, de 20 Hz a 20 kHz"></canvas></div>
        <dl class="params" id="params"></dl>
        <div class="row">
          <button id="exp" class="btn" type="button">Exportar A/B (.WAV)</button>
          <button id="eq" class="btn" type="button">Baixar EQ (.txt)</button>
        </div>
        <p id="status" class="status" role="status"></p>
      </section>
    `;

    const $ = (id) => root.querySelector('#' + id);
    const src = $('src'), fileIn = $('file'), fileInfo = $('fileInfo'), playBtn = $('play');
    const optionsEl = $('options'), feedback = $('feedback'), reveal = $('reveal');
    const canvas = $('plot'), paramsEl = $('params'), status = $('status');
    const abBtns = root.querySelectorAll('.ab button');

    /* Estado inicial do motor para esta tela */
    AudioEngine.setMode('original');
    if (!round.col) newRound(); else AudioEngine.setColoration(round.col);

    /* --- Fonte --- */
    src.value = AudioEngine.getSource();
    const syncSource = () => {
      fileIn.hidden = src.value !== 'file';
      if (src.value === 'file' && !AudioEngine.hasFile()) fileInfo.textContent = 'Escolha um arquivo .mp3, .flac ou .wav. Ele toca em loop.';
      else if (src.value !== 'file') fileInfo.textContent = 'Trecho sintetizado de 4 compassos (Am, F, C, G), em loop.';
    };
    syncSource();
    src.addEventListener('change', () => {
      syncSource();
      AudioEngine.setSource(src.value);
    });

    fileIn.addEventListener('change', async () => {
      const f = fileIn.files && fileIn.files[0];
      if (!f) return;
      fileInfo.textContent = 'Carregando ' + f.name + '...';
      try {
        const r = await AudioEngine.loadFile(f);
        fileInfo.textContent = r.name + ' (' + r.duration.toFixed(1) + ' s), em loop.';
      } catch (e) {
        fileInfo.textContent = e.message;
      }
    });

    /* --- Tocar / Parar --- */
    const syncPlay = () => { playBtn.textContent = AudioEngine.isPlaying() ? 'Parar' : 'Tocar'; };
    playBtn.addEventListener('click', async () => {
      if (AudioEngine.isPlaying()) { AudioEngine.stop(); syncPlay(); return; }
      try {
        AudioEngine.setSource(src.value);
        await AudioEngine.start();
      } catch (e) {
        fileInfo.textContent = e.message;
      }
      syncPlay();
    });
    syncPlay();

    /* --- A/B --- */
    const setAB = (mode) => {
      AudioEngine.setMode(mode);
      abBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    };
    abBtns.forEach((b) => b.addEventListener('click', () => setAB(b.dataset.mode)));
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      if (e.key === 'a' || e.key === 'A') setAB('original');
      if (e.key === 'b' || e.key === 'B') setAB('colorido');
    };
    document.addEventListener('keydown', onKey);
    cleanups.push(() => document.removeEventListener('keydown', onKey));

    /* --- Quiz --- */
    function renderOptions() {
      optionsEl.replaceChildren();
      round.options.forEach((c) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'opt';
        b.textContent = c.label;
        b.disabled = round.answered;
        if (round.answered) {
          if (c === round.col) b.classList.add('right');
          else if (c === round.picked) b.classList.add('wrong');
        }
        b.addEventListener('click', () => answer(c));
        optionsEl.appendChild(b);
      });
    }

    function answer(choice) {
      if (round.answered) return;
      round.answered = true;
      round.picked = choice;
      const ok = choice === round.col;
      feedback.className = 'feedback ' + (ok ? 'ok' : 'bad');
      feedback.textContent = ok ? 'Acertou!' : 'Não foi essa. A resposta certa está destacada.';
      renderOptions();
      showReveal();
    }

    function showReveal() {
      const c = round.col;
      reveal.hidden = false;
      paramsEl.innerHTML = [
        ['Tipo de filtro', TYPE_NAMES[c.type]],
        ['Frequência', fmtHz(c.freq)],
        ['Ganho', sign(c.gain) + ' dB'],
        ['Q', c.q.toFixed(2) + (c.type === 'peaking' ? '' : ' (não usado)')],
        ['Compensação de volume', sign(AudioEngine.compensationDb(c)) + ' dB']
      ].map(([k, v]) => '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>').join('');
      drawPlot(canvas, c);
      status.textContent = '';
    }

    function hideReveal() {
      reveal.hidden = true;
      feedback.textContent = '';
      feedback.className = 'feedback';
    }

    $('again').addEventListener('click', () => {
      newRound();
      round.picked = null;
      hideReveal();
      renderOptions();
      setAB('original');
    });

    /* --- Exportações --- */
    $('exp').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      status.textContent = 'Renderizando os dois arquivos...';
      try {
        const r = await AudioEngine.exportAB();
        download(r.original, 'original.wav');
        setTimeout(() => download(r.colorido, 'colorido.wav'), 400);
        status.textContent = 'Pronto: original.wav e colorido.wav baixados.';
      } catch (e) {
        status.textContent = 'Erro na exportação: ' + e.message;
      }
      btn.disabled = false;
    });

    $('eq').addEventListener('click', () => {
      download(new Blob([AudioEngine.eqText(round.col)], { type: 'text/plain;charset=utf-8' }), 'eq.txt');
    });

    /* --- Redimensionamento --- */
    const onResize = () => { if (!reveal.hidden) drawPlot(canvas, round.col); };
    window.addEventListener('resize', onResize);
    cleanups.push(() => window.removeEventListener('resize', onResize));

    /* Estado inicial (mantém a rodada se o usuário voltar à tela) */
    renderOptions();
    if (round.answered) {
      feedback.className = 'feedback ' + (round.picked === round.col ? 'ok' : 'bad');
      feedback.textContent = round.picked === round.col ? 'Acertou!' : 'Não foi essa. A resposta certa está destacada.';
      showReveal();
    }
  }

  /* ---------- Gráfico da curva (canvas) ---------- */
  function drawPlot(canvas, col) {
    const css = getComputedStyle(document.documentElement);
    const C = {
      grid: css.getPropertyValue('--line').trim(),
      text: css.getPropertyValue('--muted').trim(),
      zero: css.getPropertyValue('--a').trim(),
      curve: css.getPropertyValue('--b').trim()
    };
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const W = Math.max(280, rect.width), H = Math.max(180, rect.height);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    const m = { l: 42, r: 12, t: 10, b: 24 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const DB = 15;
    const lx = (f) => m.l + (Math.log10(f / 20) / 3) * pw;
    const ly = (d) => m.t + ((DB - d) / (2 * DB)) * ph;

    g.font = '11px system-ui, sans-serif';
    g.lineWidth = 1;

    // Grade horizontal (dB)
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    for (let d = -DB; d <= DB; d += 5) {
      const y = Math.round(ly(d)) + 0.5;
      g.strokeStyle = C.grid;
      g.beginPath(); g.moveTo(m.l, y); g.lineTo(W - m.r, y); g.stroke();
      g.fillStyle = C.text;
      g.fillText((d > 0 ? '+' : '') + d, m.l - 6, y);
    }
    // Grade vertical (Hz)
    g.textAlign = 'center';
    g.textBaseline = 'top';
    [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].forEach((f) => {
      const x = Math.round(lx(f)) + 0.5;
      g.strokeStyle = C.grid;
      g.beginPath(); g.moveTo(x, m.t); g.lineTo(x, H - m.b); g.stroke();
      g.fillStyle = C.text;
      g.fillText(f >= 1000 ? (f / 1000) + 'k' : String(f), x, H - m.b + 6);
    });

    // Linha de referência 0 dB
    g.strokeStyle = C.zero;
    g.lineWidth = 1.5;
    g.setLineDash([6, 4]);
    g.beginPath(); g.moveTo(m.l, ly(0)); g.lineTo(W - m.r, ly(0)); g.stroke();
    g.setLineDash([]);

    // Curva real do BiquadFilterNode
    const r = AudioEngine.curve(col, 400);
    g.beginPath();
    for (let i = 0; i < r.freqs.length; i++) {
      const x = lx(r.freqs[i]);
      const y = ly(Math.max(-DB, Math.min(DB, r.db[i])));
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.strokeStyle = C.curve;
    g.lineWidth = 2.5;
    g.lineJoin = 'round';
    g.stroke();
  }

  /* ---------- Seções em construção ---------- */
  function stub(title) {
    return (root) => {
      root.innerHTML = '<section class="panel stub"><h1>' + title + '</h1><p class="lead">Em construção</p></section>';
    };
  }

  /* ---------- Roteador ---------- */
  const ROUTES = {
    '/percepcao': { title: 'Percepção', render: renderPercepcao },
    '/equalizacao': { title: 'Equalização', render: stub('Equalização') },
    '/teoria': { title: 'Teoria', render: stub('Teoria') },
    '/escuta-ativa': { title: 'Escuta ativa', render: stub('Escuta ativa') },
    '/biblioteca': { title: 'Biblioteca', render: stub('Biblioteca') }
  };

  function route() {
    const path = location.hash.replace(/^#/, '') || '/percepcao';
    const r = ROUTES[path];
    if (!r) { location.replace('#/percepcao'); return; }

    cleanups.splice(0).forEach((fn) => fn());
    if (window.AudioEngine) AudioEngine.stop();

    app.replaceChildren();
    r.render(app);

    document.querySelectorAll('.menu a').forEach((a) => {
      if (a.dataset.route === path) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    document.title = r.title + ' | Ouvidos Surdos do Ruba v2';
    window.scrollTo(0, 0);
  }

  window.addEventListener('hashchange', route);
  route();
})();
