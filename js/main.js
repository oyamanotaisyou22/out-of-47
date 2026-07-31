/* =========================================================================
 * OUT of 47 — UIオーケストレーション
 * 人間(P1) vs CPU3人。エンジンは同時公開型なので、
 *   人間の行動を受け取る → resolve() → イベント列を順に演出
 * という流れで進む。?fast で演出短縮、?seed=N で盤面固定(検証用)。
 * ========================================================================= */
(function () {
  "use strict";
  const OO = globalThis.OO47;
  const { Game, AI, BLOCK_OF, BLOCK_INFO, legalMelds, quality, avgQuality } = OO;

  // --- 定数 --------------------------------------------------------------
  const CPUS = [
    null,
    { name: "アオ", avatar: "🦉" },
    { name: "モミジ", avatar: "🦊" },
    { name: "ウミ", avatar: "🐬" },
  ];
  const DIFFS = {
    easy: { label: "やさしい", stars: "★", ais: ["random", "random", "random"] },
    normal: { label: "ふつう", stars: "★★", ais: ["naive", "naive", "naive"] },
    hard: { label: "つよい", stars: "★★★", ais: ["heuristic", "heuristic", "heuristic"] },
    mix: { label: "ミックス", stars: "★〜★★★", ais: ["naive", "random", "heuristic"] },
  };
  const AI_STARS = { random: "★", naive: "★★", heuristic: "★★★" };
  const PARAMS = new URLSearchParams(location.search);
  const FAST = PARAMS.has("fast");
  const T = (ms) => (FAST ? Math.min(40, ms) : ms);

  // --- 状態 --------------------------------------------------------------
  let game = null;
  let seatAis = [];          // seat1-3 のAI id
  let humanResolve = null;   // 人間入力待ちの resolver
  let ui = { sel: null, meldMode: false, meldBlock: null, meldCards: [] };

  // --- ユーティリティ ----------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, T(ms)));
  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function rankClass(rank) {
    return rank <= 10 ? "r-good" : rank <= 26 ? "r-mid" : "r-bad";
  }
  function seatName(s) { return s === 0 ? "あなた" : CPUS[s].name; }
  function store(k, v) { try { localStorage.setItem("oo47." + k, v); } catch (_) {} }
  function load(k, d) { try { return localStorage.getItem("oo47." + k) ?? d; } catch (_) { return d; } }

  // --- 画面切替 ----------------------------------------------------------
  function showScreen(id) {
    for (const s of ["scr-title", "scr-game", "scr-result"]) $(s).classList.toggle("hidden", s !== id);
  }

  // ======================================================================
  // タイトル
  // ======================================================================
  let diffKey = load("diff", "normal");
  if (!DIFFS[diffKey]) diffKey = "normal";

  function initTitle() {
    const row = $("diff-row");
    row.innerHTML = "";
    for (const [key, d] of Object.entries(DIFFS)) {
      const b = el("button", "diff-btn", `<span>${d.label}</span><span class="stars">${d.stars}</span>`);
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(key === diffKey));
      b.addEventListener("click", () => {
        diffKey = key; store("diff", key);
        row.querySelectorAll(".diff-btn").forEach((x) => x.setAttribute("aria-checked", "false"));
        b.setAttribute("aria-checked", "true");
      });
      row.appendChild(b);
    }
    const wins = load("wins", "0"), plays = load("plays", "0");
    $("data-note").textContent =
      (Number(plays) > 0 ? `これまでの戦績: ${wins}勝 / ${plays}戦 ・ ` : "") + OO.DATA_DISCLAIMER;
    $("btn-start").onclick = startGame;
    $("btn-rules").onclick = showRules;
  }

  // ======================================================================
  // ゲーム進行
  // ======================================================================
  async function startGame() {
    const seed = PARAMS.has("seed") ? Number(PARAMS.get("seed")) : (Date.now() ^ (Math.random() * 1e9)) >>> 0;
    game = new Game({ seed });
    globalThis.__game = game; // デバッグ・検証用フック
    seatAis = DIFFS[diffKey].ais;
    ui = { sel: null, meldMode: false, meldBlock: null, meldCards: [] };
    store("plays", String(Number(load("plays", "0")) + 1));

    showScreen("scr-game");
    buildOpponents();
    renderAll();
    $("btn-rules2").onclick = showRules;

    await gameLoop();
  }

  async function gameLoop() {
    while (!game.over) {
      await roundIntro();
      renderAll();

      // CPUの行動を先に確定(同時公開なので状態は共有)
      const actions = [];
      actions[0] = await humanAction();
      for (let s = 1; s < 4; s++) actions[s] = AI[seatAis[s - 1]].chooseAction(game.viewFor(s));

      setHint("");
      const { events, pendingPush } = game.resolve(actions);
      await animateRound(events, actions);

      if (pendingPush) {
        if (pendingPush.seat === 0) {
          const { target, card } = await humanPush();
          const ev = game.applyPush(target, card);
          await animatePush(ev);
        } else {
          const seat = pendingPush.seat;
          const { target, card } = AI[seatAis[seat - 1]].choosePush(game.viewFor(seat));
          const ev = game.applyPush(target, card);
          await animatePush(ev);
        }
      }
      const end = game.endRound();
      clearTable();
      renderAll();
      if (end.over) {
        await sleep(500);
        showResult(end);
        return;
      }
    }
  }

  async function roundIntro() {
    const t = game.topic;
    $("hud-round").textContent = "R" + (game.round + 1); // 演出中も表示は現在のラウンド
    await banner(`<small>ROUND ${game.round + 1}</small>${t.emoji} ${esc(t.title)}`, 950);
  }

  // ======================================================================
  // 描画
  // ======================================================================
  function buildOpponents() {
    const wrap = $("opponents");
    wrap.innerHTML = "";
    for (let s = 1; s < 4; s++) {
      const o = el("div", "opp");
      o.id = "opp-" + s;
      o.innerHTML = `
        <div class="opp-head">
          <span class="opp-avatar">${CPUS[s].avatar}</span>
          <span><div class="opp-name">${CPUS[s].name}</div>
          <div class="opp-stars">${AI_STARS[seatAis[s - 1]]}</div></span>
        </div>
        <div class="opp-count" id="opp-count-${s}"></div>
        <div class="opp-dots" id="opp-dots-${s}"></div>
        <div class="opp-bubble" id="opp-bub-${s}"></div>`;
      wrap.appendChild(o);
    }
  }

  function renderOpponents() {
    const counts = game.handCounts;
    const minCount = Math.min(...counts);
    for (let s = 1; s < 4; s++) {
      $("opp-count-" + s).innerHTML = `${counts[s]}<small>枚</small>`;
      $("opp-" + s).classList.toggle("lead", counts[s] === minCount);
      const dots = $("opp-dots-" + s);
      dots.innerHTML = "";
      const byBlock = {};
      for (const c of game.hands[s]) byBlock[BLOCK_OF[c]] = (byBlock[BLOCK_OF[c]] || 0) + 1;
      for (const b of ["A", "B", "C", "D", "L"]) {
        const n = byBlock[b] || 0;
        for (let i = 0; i < n; i++) {
          const d = el("span", "dot");
          d.style.background = BLOCK_INFO[b].color;
          d.style.color = BLOCK_INFO[b].color;
          if (b !== "L" && n >= game.cfg.meldMin - 1) d.classList.add("threat"); // メルド接近
          dots.appendChild(d);
        }
      }
    }
  }

  function renderTopic() {
    const t = game.topic;
    const hintChip = t.hint
      ? `<span class="region-chip" style="background:${BLOCK_INFO[t.hint].color}">${BLOCK_INFO[t.hint].name}が強め</span>`
      : "";
    $("topic-now").innerHTML = `
      <span class="topic-emoji">${t.emoji}</span>
      <span><div class="topic-title">${esc(t.title)}</div>
      <div class="topic-sub">1位に近いほど強い ${hintChip}</div></span>`;
    $("topic-next").innerHTML = game.upcoming
      .map((u, i) => `<div class="next-chip"><span class="nlabel">${i === 0 ? "次" : "次々"}</span>${u.emoji} ${esc(u.title)}</div>`)
      .join("");
  }

  function renderHand() {
    const hand = $("hand");
    hand.innerHTML = "";
    const t = game.topic;
    const up = game.upcoming;
    const sorted = [...game.hands[0]].sort((a, b) =>
      BLOCK_OF[a] === BLOCK_OF[b] ? t.rank(a) - t.rank(b) : BLOCK_OF[a].localeCompare(BLOCK_OF[b]));
    for (const c of sorted) {
      const b = BLOCK_OF[c];
      const isLone = b === "L";
      const card = el("button", "hcard");
      card.dataset.card = c;
      card.setAttribute("aria-label", c + "を選ぶ");
      const rankHtml = isLone
        ? `<span class="hc-rank r-lone">⚡反転</span>`
        : `<span class="hc-rank ${rankClass(t.rank(c))}">${t.rank(c)}<small>位</small></span>`;
      const nextHtml = isLone
        ? `<div class="hc-next"><span>勝負せず−1</span></div>`
        : `<div class="hc-next">${up.map((u) => `<span>${u.emoji}${u.rank(c)}</span>`).join("")}</div>`;
      card.innerHTML = `<span class="hc-top" style="background:${BLOCK_INFO[b].color}"></span>
        <span class="hc-name">${esc(c)}</span>${rankHtml}${nextHtml}`;
      card.addEventListener("click", () => onCardTap(c));
      if (ui.sel === c) card.classList.add("sel");
      if (ui.meldMode && ui.meldCards.includes(c)) card.classList.add("meld-sel");
      hand.appendChild(card);
    }
  }

  function renderHud() {
    $("hud-deck").textContent = `🂠 ${game.deck.length}`;
  }

  function renderAll() {
    renderOpponents();
    renderTopic();
    renderHand();
    renderHud();
    updateActionBar();
  }

  function setHint(html) { $("hint-bar").innerHTML = html; }

  // ======================================================================
  // 人間の入力
  // ======================================================================
  function humanAction() {
    return new Promise((resolve) => { humanResolve = resolve; updateActionBar(); });
  }

  function onCardTap(c) {
    if (!humanResolve) return;
    if (ui.meldMode) {
      // メルドモード: 対象ブロックのカードをトグル(最低枚数は維持)
      if (BLOCK_OF[c] === ui.meldBlock) {
        const i = ui.meldCards.indexOf(c);
        if (i >= 0 && ui.meldCards.length > game.cfg.meldMin) ui.meldCards.splice(i, 1);
        else if (i < 0) ui.meldCards.push(c);
      } else if (BLOCK_OF[c] !== "L" && legalMelds(game.hands[0], game.cfg)[BLOCK_OF[c]]) {
        // 別の宣言可能ブロックをタップ → 対象を切り替え
        ui.meldBlock = BLOCK_OF[c];
        ui.meldCards = game.hands[0].filter((x) => BLOCK_OF[x] === ui.meldBlock);
      }
    } else {
      ui.sel = ui.sel === c ? null : c;
    }
    renderHand();
    updateActionBar();
  }

  function updateActionBar() {
    const btnPlay = $("btn-play");
    const btnMeld = $("btn-meld");
    const waiting = !!humanResolve;
    const melds = waiting ? legalMelds(game.hands[0], game.cfg) : {};
    const meldable = Object.keys(melds);

    btnMeld.classList.toggle("hidden", !waiting || (meldable.length === 0 && !ui.meldMode));

    if (!waiting) {
      btnPlay.disabled = true;
      btnPlay.textContent = "判定中…";
      return;
    }
    if (ui.meldMode) {
      const n = ui.meldCards.length;
      btnMeld.textContent = "やめる";
      btnPlay.disabled = false;
      btnPlay.textContent = `${BLOCK_INFO[ui.meldBlock].name}${n}枚を捨てる(−${n - game.cfg.meldRefill}枚)`;
      setHint(`同じブロックのカードをタップで外せる(最低${game.cfg.meldMin}枚)`);
      btnPlay.onclick = confirmMeld;
      btnMeld.onclick = exitMeldMode;
      return;
    }
    btnMeld.textContent = meldable.length
      ? `メルド ${meldable.map((b) => BLOCK_INFO[b].label + "×" + melds[b]).join(" ")}`
      : "メルド";
    btnMeld.onclick = enterMeldMode;
    if (ui.sel) {
      btnPlay.disabled = false;
      btnPlay.textContent = `「${ui.sel}」を出す`;
      setHint(BLOCK_OF[ui.sel] === "L"
        ? `⚡ <b>${esc(ui.sel)}</b>を出すと判定反転!最下位のカードが勝つ(自分は勝負に参加せず−1枚)`
        : `${game.topic.title}: ${esc(ui.sel)}は全国${game.topic.rank(ui.sel)}位`);
      btnPlay.onclick = confirmPlay;
    } else {
      btnPlay.disabled = true;
      btnPlay.textContent = "カードを選ぼう";
      setHint(meldable.length ? `メルドで一気に減らせる(${meldable.map((b) => BLOCK_INFO[b].name).join("・")})` : "");
    }
  }

  function enterMeldMode() {
    const melds = legalMelds(game.hands[0], game.cfg);
    const blocks = Object.keys(melds).sort((a, b) => melds[b] - melds[a]);
    if (!blocks.length) return;
    ui.meldMode = true;
    ui.meldBlock = blocks[0];
    ui.meldCards = game.hands[0].filter((c) => BLOCK_OF[c] === ui.meldBlock);
    ui.sel = null;
    renderHand();
    updateActionBar();
  }
  function exitMeldMode() {
    ui.meldMode = false; ui.meldBlock = null; ui.meldCards = [];
    renderHand(); updateActionBar();
  }
  function confirmMeld() {
    const r = humanResolve; humanResolve = null;
    const action = { type: "meld", block: ui.meldBlock, cards: [...ui.meldCards] };
    exitMeldMode();
    r(action);
  }
  function confirmPlay() {
    const r = humanResolve; humanResolve = null;
    const c = ui.sel; ui.sel = null;
    renderHand();
    r({ type: "play", card: c });
  }

  // ======================================================================
  // ラウンド演出
  // ======================================================================
  function slotEl(seat) { return document.querySelector(`#table-slots .slot[data-seat="${seat}"]`); }

  function buildTableSlots() {
    const wrap = $("table-slots");
    wrap.innerHTML = "";
    for (let s = 0; s < 4; s++) {
      const slot = el("div", "slot");
      slot.dataset.seat = s;
      slot.innerHTML = `<div class="slot-name">${s === 0 ? "あなた" : CPUS[s].avatar + " " + CPUS[s].name}</div>
        <div class="slot-card"></div><div class="slot-rank"></div>`;
      wrap.appendChild(slot);
    }
  }
  function clearTable() { buildTableSlots(); $("hud-rev").classList.add("hidden"); }

  async function bubble(seat, text, ms) {
    const b = $("opp-bub-" + seat);
    if (!b) return;
    b.textContent = text;
    b.classList.add("show");
    if (ms) { await sleep(ms); b.classList.remove("show"); }
  }

  function banner(html, ms, cls = "") {
    const layer = $("banner-layer");
    const b = el("div", "banner " + cls, html);
    layer.appendChild(b);
    return sleep(ms).then(() => b.remove());
  }

  async function animateRound(events, actions) {
    buildTableSlots();
    renderHand();
    renderHud();

    // 提出の間(CPUがそれぞれ確定していく)
    for (let s = 1; s < 4; s++) {
      bubble(s, "決めた!", 900);
      await sleep(160);
    }

    // 裏向きで場に出す(メルドは宣言として見える)
    for (let s = 0; s < 4; s++) {
      const a = actions[s];
      const sc = slotEl(s).querySelector(".slot-card");
      if (a.type === "meld") {
        sc.innerHTML = `<div class="played-card meld-note">メルド!<br>${BLOCK_INFO[a.block].name}<br>×${a.cards.length}</div>`;
      } else {
        sc.innerHTML = `<div class="card-back">🗾</div>`;
      }
      await sleep(110);
    }
    await sleep(450);

    // 一斉公開
    for (let s = 0; s < 4; s++) {
      const a = actions[s];
      if (a.type !== "play") continue;
      const sc = slotEl(s).querySelector(".slot-card");
      const b = BLOCK_OF[a.card];
      sc.innerHTML = `<div class="played-card${b === "L" ? " lone-note" : ""}">
        <span class="pc-block" style="background:${BLOCK_INFO[b].color}"></span>
        <span class="pc-name">${esc(a.card)}</span>${b === "L" ? "⚡" : ""}</div>`;
    }
    await sleep(500);

    // イベントを順に処理
    let battleEv = null;
    for (const ev of events) {
      if (ev.t === "meld") {
        await banner(`${seatName(ev.seat)} が<br>${BLOCK_INFO[ev.block].name}ブロック ×${ev.size} を処分!<small>−${ev.size - 1}枚</small>`, 900);
      } else if (ev.t === "reversal") {
        document.body.appendChild(el("div", "rev-flash"));
        setTimeout(() => document.querySelector(".rev-flash")?.remove(), 600);
        $("hud-rev").classList.remove("hidden");
        const names = ev.by.map((x) => `${seatName(x.seat)}の${x.card}`).join("・");
        await banner(`⚡ 判定反転!<small>${esc(names)} — このラウンドは最下位が勝つ</small>`, 1450, "rev");
      } else if (ev.t === "battle") {
        battleEv = ev;
        await animateBattle(ev);
      } else if (ev.t === "noBattle") {
        await banner("勝負なし<small>全員がカードを出さなかった</small>", 1000);
      } else if (ev.t === "reshuffle") {
        await banner("🂠 山札を作り直した<small>捨て札をシャッフルして山に戻す</small>", 900);
      }
    }
    renderOpponents();
    renderHud();
    if (battleEv) await showRankStrip(battleEv);
  }

  async function animateBattle(ev) {
    // 順位を表示
    for (const p of ev.ranked) {
      const sr = slotEl(p.seat).querySelector(".slot-rank");
      sr.innerHTML = `<span class="rk-num">${p.rank}</span>位`;
      sr.classList.add("show");
      await sleep(190);
    }
    await sleep(280);
    slotEl(ev.winner).classList.add("win");
    const wCard = ev.ranked[0];
    if (ev.solo) {
      await banner(`${seatName(ev.winner)} の単独勝利!<small>カードを出したのは1人だけ</small>`, 1100, "gold");
    } else {
      await banner(
        `${seatName(ev.winner)} の勝ち!<small>${esc(wCard.card)}(全国${wCard.rank}位)${ev.reversed ? " — 反転中は最下位が最強" : ""}</small>`,
        1250, "gold");
    }
  }

  // 順位帯の表示(知識が残る演出)
  function showRankStrip(ev) {
    return new Promise((resolve) => {
      const t = game.usedTopics.length >= 0 ? game.topic : null; // resolve中はまだ現在のお題
      const rows = ev.ranked
        .map((p, i) => `<div class="rs-row${p.seat === ev.winner ? " winner" : ""}" style="animation-delay:${i * 0.06}s">
            <span class="rr-rank">${p.rank}位</span>
            <span class="rr-name">${esc(p.card)}</span>
            <span class="rr-who">${seatName(p.seat)}${p.seat === ev.winner ? " 🏆" : ""}</span>
          </div>`).join("");
      const markers = ev.ranked
        .map((p) => `<span class="rs-marker" style="left:${((p.rank - 1) / 46) * 100}%;background:${BLOCK_INFO[BLOCK_OF[p.card]].color}"></span>`)
        .join("");
      const fact = `💡 ${esc(t.title)}の全国1位は<b>${esc(t.top1)}</b>、最下位は<b>${esc(t.last)}</b>${t.note ? `<br><span style="opacity:.75">※${esc(t.note)}</span>` : ""}`;
      openOverlay(`
        <div class="modal">
          <h2>${t.emoji} ${esc(t.title)}</h2>
          <div class="rank-strip">
            <div class="rs-bar${ev.reversed ? " reversed" : ""}">${markers}</div>
            <div class="rs-labels"><span>1位${ev.reversed ? "" : " ← 強い"}</span><span>${ev.reversed ? "強い → " : ""}47位</span></div>
          </div>
          <div class="rs-list">${rows}</div>
          <div class="rs-fact">${fact}</div>
          <div class="modal-actions"><button class="btn btn-primary" id="rs-ok">OK</button></div>
        </div>`);
      let done = false;
      const finish = () => { if (!done) { done = true; closeOverlay(); resolve(); } };
      $("rs-ok").onclick = finish;
      setTimeout(finish, T(FAST ? 60 : 3400)); // 自動で先に進む(タップで即)
    });
  }

  // ======================================================================
  // 押し付け
  // ======================================================================
  function humanPush() {
    return new Promise((resolve) => {
      const hand = game.hands[0];
      const counts = game.handCounts;
      const minOpp = Math.min(counts[1], counts[2], counts[3]);
      let target = null, card = null;

      const targetsHtml = [1, 2, 3].map((s) => {
        const dots = game.hands[s].map((c) =>
          `<span class="dot" style="background:${BLOCK_INFO[BLOCK_OF[c]].color}"></span>`).join("");
        return `<button class="pt-btn" data-seat="${s}" role="radio" aria-checked="false">
          <span class="pt-avatar">${CPUS[s].avatar}</span>
          <span class="pt-name">${CPUS[s].name}</span>
          <span class="pt-count">${counts[s]}枚</span>
          <span class="pt-dots">${dots}</span>
          ${counts[s] === minOpp ? '<span class="pt-lead">⚠ 首位</span>' : ""}
        </button>`;
      }).join("");

      openOverlay(`
        <div class="modal">
          <h2>🏆 1位!手札を押し付けよう</h2>
          <p class="m-sub">出した1枚に加えて、手札1枚を相手に渡せる(あなた−2枚)。<br>上がりに近い相手を止めるのが定石。</p>
          <div class="push-targets" id="push-targets">${targetsHtml}</div>
          <div class="push-cards" id="push-cards"></div>
          <div class="modal-actions">
            <button class="btn btn-primary" id="push-ok" disabled>押し付ける</button>
          </div>
        </div>`);

      const renderCards = () => {
        const wrap = $("push-cards");
        wrap.innerHTML = "";
        for (const c of hand) {
          const b = BLOCK_OF[c];
          const feeds = target !== null && b !== "L" &&
            game.hands[target].filter((x) => BLOCK_OF[x] === b).length >= game.cfg.meldMin - 1;
          const btn = el("button", "hcard" + (card === c ? " sel" : ""));
          btn.setAttribute("aria-label", c + "を押し付ける");
          btn.innerHTML = `<span class="hc-top" style="background:${BLOCK_INFO[b].color}"></span>
            <span class="hc-name">${esc(c)}</span>
            ${b === "L" ? '<span class="hc-rank r-lone">⚡</span>'
              : `<span class="hc-rank ${rankClass(game.topic.rank(c))}">${game.topic.rank(c)}<small>位</small></span>`}
            ${feeds ? '<span class="hc-warn" title="相手のメルドが完成に近づく">⚠️</span>' : ""}`;
          btn.onclick = () => { card = c; renderCards(); update(); };
          wrap.appendChild(btn);
        }
      };
      const update = () => { $("push-ok").disabled = target === null || card === null; };

      document.querySelectorAll("#push-targets .pt-btn").forEach((b) => {
        b.onclick = () => {
          target = Number(b.dataset.seat);
          document.querySelectorAll("#push-targets .pt-btn").forEach((x) => x.setAttribute("aria-checked", "false"));
          b.setAttribute("aria-checked", "true");
          renderCards(); update();
        };
      });
      renderCards();
      $("push-ok").onclick = () => { closeOverlay(); resolve({ target, card }); };
    });
  }

  async function animatePush(ev) {
    const fromEl = ev.from === 0 ? $("hand") : $("opp-" + ev.from);
    const toEl = ev.to === 0 ? $("hand") : $("opp-" + ev.to);
    const f = fromEl.getBoundingClientRect();
    const t2 = toEl.getBoundingClientRect();
    const fly = el("div", "fly-card", esc(ev.card));
    fly.style.borderTopColor = BLOCK_INFO[BLOCK_OF[ev.card]].color;
    fly.style.left = f.left + f.width / 2 - 29 + "px";
    fly.style.top = f.top + f.height / 2 - 38 + "px";
    fly.style.transition = `transform ${T(650)}ms cubic-bezier(.3,.7,.3,1)`;
    $("fx-layer").appendChild(fly);
    await sleep(30);
    fly.style.transform =
      `translate(${t2.left + t2.width / 2 - (f.left + f.width / 2)}px, ${t2.top + t2.height / 2 - (f.top + f.height / 2)}px) rotate(8deg)`;
    const msg = ev.to === 0
      ? `${seatName(ev.from)} があなたに「${esc(ev.card)}」を押し付けた!`
      : `${seatName(ev.from)} ▶ ${seatName(ev.to)} に「${esc(ev.card)}」を押し付けた`;
    await banner(msg + `<small>${seatName(ev.from)} −2枚 / ${seatName(ev.to)} +1枚</small>`, 1350);
    fly.remove();
    if (ev.to !== 0) $("opp-" + ev.to).classList.add("pushed-flash");
    setTimeout(() => $("opp-" + ev.to)?.classList?.remove("pushed-flash"), 800);
    renderAll();
  }

  // ======================================================================
  // 結果
  // ======================================================================
  function showResult(end) {
    const meWin = end.winner === 0;
    if (meWin) store("wins", String(Number(load("wins", "0")) + 1));
    const counts = game.handCounts;
    const order = [0, 1, 2, 3].sort((a, b) =>
      (a === end.winner ? -1 : counts[a]) - (b === end.winner ? -1 : counts[b]));
    const medals = ["🥇", "🥈", "🥉", "4️⃣"];
    const typeText = { battle: "順位勝負で上がり", push: "最後の1枚を押し付けて上がり", lone: "一匹狼で上がり", meld: "メルドで上がり", timeout: "規定ラウンド終了" };

    const placements = order.map((s, i) => `
      <div class="place-row${s === 0 ? " me" : ""}">
        <span class="pl-medal">${medals[i]}</span>
        <span class="pl-name">${s === 0 ? "あなた" : CPUS[s].avatar + " " + CPUS[s].name}</span>
        <span class="pl-cards">${s === end.winner ? "上がり!" : "残り" + counts[s] + "枚"}</span>
      </div>`).join("");

    $("result-inner").innerHTML = `
      <div class="result-emoji">${meWin ? "🎉" : "🗾"}</div>
      <div class="result-title ${meWin ? "win" : ""}">${meWin ? "勝利!" : seatName(end.winner) + "の勝ち"}</div>
      <div class="result-sub">${typeText[end.winType] || ""} ・ ${game.round}ラウンド</div>
      <div class="placements">${placements}</div>
      <div class="result-stats">
        <div class="stat-tile"><div class="st-num">${game.record.pushesGiven[0]}</div><div class="st-label">押し付けた</div></div>
        <div class="stat-tile"><div class="st-num">${game.record.pushesTaken[0]}</div><div class="st-label">押し付けられた</div></div>
        <div class="stat-tile"><div class="st-num">${game.record.reversals}</div><div class="st-label">判定反転</div></div>
      </div>
      <div class="result-btns">
        <button class="btn btn-primary btn-big" id="btn-again">もう一度あそぶ</button>
        <button class="btn btn-ghost" id="btn-title">タイトルへ</button>
      </div>`;
    showScreen("scr-result");
    if (meWin) confetti();
    $("btn-again").onclick = startGame;
    $("btn-title").onclick = () => { initTitle(); showScreen("scr-title"); };
  }

  function confetti() {
    const colors = ["#f5c445", "#e4574f", "#4d82d8", "#3f9e6a", "#9b5fd0", "#fff"];
    for (let i = 0; i < 60; i++) {
      const c = el("div", "confetti");
      c.style.left = Math.random() * 100 + "vw";
      c.style.width = 5 + Math.random() * 6 + "px";
      c.style.height = 8 + Math.random() * 8 + "px";
      c.style.background = colors[i % colors.length];
      c.style.animationDuration = 1.7 + Math.random() * 1.8 + "s";
      c.style.animationDelay = Math.random() * 0.8 + "s";
      $("fx-layer").appendChild(c);
      setTimeout(() => c.remove(), 4500);
    }
  }

  // ======================================================================
  // オーバーレイ / ルール
  // ======================================================================
  function openOverlay(html) {
    $("overlay-content").innerHTML = html;
    $("overlay").classList.remove("hidden");
  }
  function closeOverlay() {
    $("overlay").classList.add("hidden");
    $("overlay-content").innerHTML = "";
  }

  function showRules() {
    openOverlay(`
      <div class="modal">
        <h2>📖 ルール</h2>
        <div class="rules-body">
          <h3>勝利条件</h3>
          手札を先に<b>0枚</b>にした人の勝ち。
          <h3>ラウンドの流れ</h3>
          <ul>
            <li>お題が出たら、全員<b>同時に</b>手札から1枚出す(またはメルド)</li>
            <li>お題の<b>全国順位が最も良い</b>カードを出した人が1位</li>
            <li><b>1位</b>: 出した札を捨て、さらに手札1枚を<b>好きな相手に押し付ける</b>(−2枚)</li>
            <li><b>1位以外</b>: 出した札を捨てて山から1枚引く(±0)</li>
          </ul>
          <h3>メルド</h3>
          同じ地方ブロック(枠の色)<b>4枚以上</b>を宣言すると、まとめて捨てて山から1枚引ける(4枚なら<b>−3枚</b>)。そのラウンドの勝負には参加しない。
          <h3>一匹狼(北海道・沖縄)</h3>
          出すとそのラウンドは<b>判定が反転</b>し、<b>最下位のカードが勝つ</b>。出した本人は勝負に参加せず1枚捨てるだけ(−1枚)。メルドには使えない。
          <h3>読み合いのヒント</h3>
          相手の手札は<b>枚数とブロックの色</b>だけ見える。同じ色が3つ以上並んだらメルドが近い。押し付けでリーチを止めろ!
          <p class="rules-src">${OO.DATA_DISCLAIMER}<br>設計の検証データはリポジトリの docs/ を参照。</p>
        </div>
        <div class="modal-actions"><button class="btn btn-primary" id="rules-ok">とじる</button></div>
      </div>`);
    $("rules-ok").onclick = closeOverlay;
  }

  // ======================================================================
  document.addEventListener("DOMContentLoaded", () => {
    initTitle();
    buildTableSlots();
    if (PARAMS.has("autostart")) startGame(); // 検証用
  });
})();
