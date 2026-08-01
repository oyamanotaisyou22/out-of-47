/* =========================================================================
 * OUT of 47 — サウンド(WebAudio合成・外部アセットなし)
 *
 * 音源ファイルを使わず、すべてオシレータとノイズで生成する。
 * 依存ゼロ・追加ダウンロードなしでGitHub Pagesでもそのまま鳴る。
 * ブラウザの自動再生制限のため、最初のユーザー操作で init() すること。
 * ========================================================================= */
(function (g) {
  "use strict";
  const OO = (g.OO47 = g.OO47 || {});

  let ctx = null;
  let master = null, bgmGain = null, sfxGain = null;
  let bgmOn = true, sfxOn = true;
  let bgmTimer = null;

  function init() {
    if (ctx) { if (ctx.state === "suspended") ctx.resume(); return; }
    ctx = new (g.AudioContext || g.webkitAudioContext)();
    master = ctx.createGain(); master.gain.value = 0.9; master.connect(ctx.destination);
    bgmGain = ctx.createGain(); bgmGain.gain.value = bgmOn ? 0.16 : 0; bgmGain.connect(master);
    sfxGain = ctx.createGain(); sfxGain.gain.value = sfxOn ? 0.5 : 0; sfxGain.connect(master);
  }

  // --- 基本部品 ----------------------------------------------------------
  function tone(dest, { freq = 440, type = "sine", t0 = 0, dur = 0.15, vol = 0.3,
                        attack = 0.005, glide = null }) {
    const start = ctx.currentTime + t0;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (glide) osc.frequency.exponentialRampToValueAtTime(glide, start + dur);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(vol, start + attack);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
    osc.connect(gain); gain.connect(dest);
    osc.start(start); osc.stop(start + dur + 0.02);
  }
  function noise(dest, { t0 = 0, dur = 0.1, vol = 0.2, hp = 2000 }) {
    const start = ctx.currentTime + t0;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const flt = ctx.createBiquadFilter(); flt.type = "highpass"; flt.frequency.value = hp;
    const gain = ctx.createGain(); gain.gain.value = vol;
    src.connect(flt); flt.connect(gain); gain.connect(dest);
    src.start(start);
  }
  const N = (n) => 440 * Math.pow(2, (n - 69) / 12); // MIDIノート→周波数

  // --- SFX ---------------------------------------------------------------
  const SFX = {
    tap()      { tone(sfxGain, { freq: 900, type: "sine", dur: 0.05, vol: 0.15 }); },
    select()   { tone(sfxGain, { freq: 660, type: "triangle", dur: 0.07, vol: 0.2 });
                 tone(sfxGain, { freq: 990, type: "triangle", t0: 0.04, dur: 0.07, vol: 0.15 }); },
    play()     { noise(sfxGain, { dur: 0.12, vol: 0.25, hp: 1200 });
                 tone(sfxGain, { freq: 300, glide: 520, type: "sine", dur: 0.12, vol: 0.18 }); },
    flip()     { noise(sfxGain, { dur: 0.06, vol: 0.2, hp: 3000 });
                 tone(sfxGain, { freq: 1200, type: "square", dur: 0.04, vol: 0.06 }); },
    deal()     { noise(sfxGain, { dur: 0.05, vol: 0.15, hp: 2500 }); },
    meld()     { [64, 68, 71, 76].forEach((n, i) =>
                   tone(sfxGain, { freq: N(n), type: "triangle", t0: i * 0.05, dur: 0.22, vol: 0.2 })); },
    win()      { [69, 73, 76, 81].forEach((n, i) =>
                   tone(sfxGain, { freq: N(n), type: "square", t0: i * 0.07, dur: 0.16, vol: 0.12 })); },
    push()     { tone(sfxGain, { freq: 800, glide: 200, type: "sine", dur: 0.25, vol: 0.25 });
                 noise(sfxGain, { t0: 0.22, dur: 0.08, vol: 0.3, hp: 800 }); },
    reversal() { tone(sfxGain, { freq: 220, glide: 880, type: "sawtooth", dur: 0.5, vol: 0.16 });
                 tone(sfxGain, { freq: 233, glide: 932, type: "sawtooth", t0: 0.02, dur: 0.5, vol: 0.12 }); },
    void_()    { tone(sfxGain, { freq: 400, glide: 150, type: "square", dur: 0.3, vol: 0.14 });
                 tone(sfxGain, { freq: 400, glide: 150, type: "square", t0: 0.18, dur: 0.35, vol: 0.12 }); },
    lose()     { [64, 60, 57, 52].forEach((n, i) =>
                   tone(sfxGain, { freq: N(n), type: "triangle", t0: i * 0.12, dur: 0.3, vol: 0.14 })); },
    fanfare()  { [[69, 0], [69, 0.12], [69, 0.24], [73, 0.36], [76, 0.52], [81, 0.72]].forEach(([n, t]) =>
                   tone(sfxGain, { freq: N(n), type: "square", t0: t, dur: 0.3, vol: 0.13 }));
                 [[57, 0], [61, 0.36], [64, 0.72]].forEach(([n, t]) =>
                   tone(sfxGain, { freq: N(n), type: "triangle", t0: t, dur: 0.5, vol: 0.14 })); },
  };

  function sfx(name) {
    if (!ctx || !sfxOn) return;
    (SFX[name === "void" ? "void_" : name] || (() => {}))();
  }

  // --- BGM(生成ループ) ---------------------------------------------------
  // A メジャー系の I–V–vi–IV。ベース+アルペジオ+ハットの軽いチップチューン
  const PROG = [
    [57, 61, 64], // A
    [52, 56, 59], // E
    [54, 57, 61], // F#m
    [50, 54, 57], // D
  ];
  const BPM = 96;
  const BEAT = 60 / BPM;
  let barIndex = 0, nextBarTime = 0;

  function scheduleBar() {
    const chord = PROG[barIndex % PROG.length];
    const t0 = nextBarTime - ctx.currentTime;
    // ベース(ルート、8分)
    for (let i = 0; i < 4; i++) {
      tone(bgmGain, { freq: N(chord[0] - 12), type: "triangle",
        t0: t0 + i * BEAT, dur: BEAT * 0.85, vol: 0.5, attack: 0.01 });
    }
    // アルペジオ(16分でコードトーンを回す)
    for (let i = 0; i < 8; i++) {
      const n = chord[[0, 1, 2, 1, 0, 2, 1, 2][i]] + (i === 5 ? 12 : 0);
      tone(bgmGain, { freq: N(n + 12), type: "square",
        t0: t0 + i * BEAT * 0.5, dur: BEAT * 0.32, vol: 0.10, attack: 0.005 });
    }
    // ハット
    for (let i = 0; i < 4; i++) {
      noise(bgmGain, { t0: t0 + i * BEAT + BEAT * 0.5, dur: 0.03, vol: 0.05, hp: 7000 });
    }
    nextBarTime += BEAT * 4;
    barIndex++;
  }

  function startBgm() {
    if (!ctx || bgmTimer) return;
    barIndex = 0;
    nextBarTime = ctx.currentTime + 0.05;
    scheduleBar();
    bgmTimer = setInterval(() => {
      while (nextBarTime < ctx.currentTime + 1.2) scheduleBar();
    }, 300);
  }
  function stopBgm() {
    if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; }
  }

  // --- 設定 --------------------------------------------------------------
  function setBgm(on) {
    bgmOn = on;
    if (bgmGain) bgmGain.gain.linearRampToValueAtTime(on ? 0.16 : 0, ctx.currentTime + 0.2);
  }
  function setSfx(on) {
    sfxOn = on;
    if (sfxGain) sfxGain.gain.value = on ? 0.5 : 0;
  }

  OO.Audio = { init, sfx, startBgm, stopBgm, setBgm, setSfx,
    get bgmOn() { return bgmOn; }, get sfxOn() { return sfxOn; } };
})(globalThis);
