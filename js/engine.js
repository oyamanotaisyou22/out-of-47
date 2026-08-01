/* =========================================================================
 * OUT of 47 — ゲームエンジン(v6ルール)
 *
 * v5(sim/v5/game_v5.py)からのプレイテスト反映:
 *   ・一匹狼(北海道・沖縄)は選択制——
 *     「ふつうに出す」= 通常カードとして順位勝負に参加
 *     「反転で出す」= 一匹狼を捨てて(-1)判定反転をトグルし、
 *       さらに通常カード1枚を同時に勝負へ出せる
 *   ・判定反転は次に反転が出るまで継続(グローバル状態)
 *   ・順位勝負の1位が同率なら引き分け=無効試合。出したカードは手札へ差し戻し
 *   ・相手の手札は枚数のみ公開。捨て札は誰が何を捨てたかログで公開
 *
 * 不変条件(毎フェーズ検証): 山札+捨て札+全手札 = 47枚 / 手札は0枚以上
 * ========================================================================= */
(function (g) {
  "use strict";
  const OO = (g.OO47 = g.OO47 || {});
  const { BLOCK_OF, ALL_PREFS, TOPICS } = OO;

  const CONFIG = Object.freeze({
    players: 4,
    initialHand: 7,
    meldMin: 4,
    meldRefill: 1,
    winnerPush: true,
    losersRedraw: true,
    loneReversal: true,
    preview: 2,       // 先読みできるお題の数
    maxRounds: 200,
  });

  // mulberry32(シード指定で完全再現)
  function makeRng(seed) {
    let a = seed >>> 0;
    const next = () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      random: next,
      int: (n) => Math.floor(next() * n),
      pick: (arr) => arr[Math.floor(next() * arr.length)],
      shuffle(arr) {
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(next() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      },
    };
  }

  class InvariantError extends Error {}

  // 宣言可能なメルド {block: 最大枚数}
  function legalMelds(hand, cfg = CONFIG) {
    const counts = {};
    for (const c of hand) counts[BLOCK_OF[c]] = (counts[BLOCK_OF[c]] || 0) + 1;
    const out = {};
    for (const b of ["A", "B", "C", "D"]) {
      if ((counts[b] || 0) >= cfg.meldMin) out[b] = counts[b];
    }
    return out;
  }

  // 順位の強さ 0..1(1が最強)。reversed時は最下位が最強
  function quality(rank, reversed_) {
    return reversed_ ? (rank - 1) / 46 : (47 - rank) / 46;
  }

  // 通常カード(一匹狼以外)
  const normalCards = (hand) => hand.filter((c) => BLOCK_OF[c] !== "L");
  const loneCards = (hand) => hand.filter((c) => BLOCK_OF[c] === "L");

  class Game {
    constructor({ seed = Date.now() >>> 0, cfg = CONFIG } = {}) {
      this.cfg = cfg;
      this.seed = seed >>> 0;
      this.rng = makeRng(this.seed);

      const deck = this.rng.shuffle([...ALL_PREFS]);
      this.hands = [];
      for (let s = 0; s < cfg.players; s++) {
        this.hands.push(deck.splice(0, cfg.initialHand));
      }
      this.deck = deck;               // 19枚
      this.discard = [];
      this.discardLog = [];           // {round, seat, card, via} 公開情報(推測の材料)
      this.reversed = false;          // ⚡判定反転(次の反転まで継続)

      // お題キュー(尽きたら使用済みを再シャッフル)
      this.topicQueue = this.rng.shuffle([...TOPICS]);
      this.usedTopics = [];
      this.round = 0;
      this.over = false;
      this.winner = null;
      this.winType = null;
      this.pendingPush = null;        // {seat} 押し付け待ち

      this.record = {
        melds: 0, meldCards: 0, reversals: 0, battles: 0, voids: 0,
        pushesGiven: [0, 0, 0, 0], pushesTaken: [0, 0, 0, 0],
        winsBy: [0, 0, 0, 0], reshuffles: 0,
      };
      this._check("配札直後");
    }

    // --- 内部 ------------------------------------------------------------
    _check(where, aside = 0) {
      const total =
        this.deck.length + this.discard.length +
        this.hands.reduce((s, h) => s + h.length, 0) + aside;
      if (total !== 47) {
        throw new InvariantError(
          `総枚数違反[${where}]: ${total}枚 (山${this.deck.length} 捨${this.discard.length} ` +
          `手${this.hands.map((h) => h.length)} 保留${aside})`);
      }
      for (const h of this.hands) {
        if (h.length < 0) throw new InvariantError(`手札が負[${where}]`);
      }
      if (aside === 0) {
        const seen = new Set([...this.deck, ...this.discard, ...this.hands.flat()]);
        if (seen.size !== 47) throw new InvariantError(`カードの重複または欠落[${where}]`);
      }
    }

    _draw(events) {
      if (this.deck.length === 0) {
        if (this.discard.length === 0) return null; // 理論上ほぼ到達しない
        this.deck = this.rng.shuffle([...this.discard]);
        this.discard = [];
        this.record.reshuffles++;
        if (events) events.push({ t: "reshuffle", deck: this.deck.length });
      }
      return this.deck.pop();
    }

    _nextTopic() {
      if (this.topicQueue.length <= this.cfg.preview) {
        this.topicQueue.push(...this.rng.shuffle(this.usedTopics.splice(0)));
      }
    }

    get topic() { return this.topicQueue[0]; }
    get upcoming() { return this.topicQueue.slice(1, 1 + this.cfg.preview); }
    get handCounts() { return this.hands.map((h) => h.length); }

    // AI用の視界(公開情報 + 自分の手札のみ)
    // v6: 相手の手札の中身・ブロック構成は見えない。枚数と捨て札ログのみ
    viewFor(seat) {
      return {
        seat,
        hand: [...this.hands[seat]],
        handCounts: this.handCounts,
        topic: this.topic,
        upcoming: this.upcoming,
        deckCount: this.deck.length,
        discard: [...this.discard],
        discardLog: this.discardLog.map((e) => ({ ...e })),
        reversed: this.reversed,
        rng: this.rng,
        cfg: this.cfg,
      };
    }

    _validate(seat, a) {
      const hand = this.hands[seat];
      if (a.type === "play") {
        if (!hand.includes(a.card)) {
          throw new InvariantError(`手札にないカード: P${seat + 1} ${a.card}`);
        }
        return;
      }
      if (a.type === "reversal") {
        if (!hand.includes(a.lone) || BLOCK_OF[a.lone] !== "L") {
          throw new InvariantError(`反転に使えないカード: P${seat + 1} ${a.lone}`);
        }
        if (a.card != null) {
          if (!hand.includes(a.card) || a.card === a.lone) {
            throw new InvariantError(`反転の同時出しが不正: P${seat + 1} ${a.card}`);
          }
        } else if (hand.length > 1) {
          throw new InvariantError(`反転時は勝負カードの同時出しが必要: P${seat + 1}`);
        }
        return;
      }
      if (a.type === "meld") {
        if (!Array.isArray(a.cards) || a.cards.length < this.cfg.meldMin) {
          throw new InvariantError(`メルド枚数不足: P${seat + 1}`);
        }
        if (new Set(a.cards).size !== a.cards.length) {
          throw new InvariantError(`メルドにカード重複: P${seat + 1}`);
        }
        for (const c of a.cards) {
          if (!hand.includes(c) || BLOCK_OF[c] !== a.block || a.block === "L") {
            throw new InvariantError(`不正なメルド: P${seat + 1} ${a.block} ${c}`);
          }
        }
        return;
      }
      throw new InvariantError(`未知の行動: ${a.type}`);
    }

    // --- ラウンド処理 -----------------------------------------------------
    // actions: 座席順の配列 {type:'play',card} | {type:'meld',block,cards[]}
    // 戻り値: {events, pendingPush}  押し付けが必要なら applyPush() を待つ
    resolve(actions) {
      if (this.over) throw new InvariantError("終了後のresolve");
      if (this.pendingPush) throw new InvariantError("押し付け未処理");
      this.round++;
      this._lastPusher = null;
      const cfg = this.cfg;
      const topic = this.topic;
      const events = [];
      actions.forEach((a, s) => this._validate(s, a));

      events.push({
        t: "actions",
        list: actions.map((a, s) => ({ seat: s, ...a })),
        topic: topic.id,
      });

      // 1) メルド(座席順)
      for (let s = 0; s < cfg.players; s++) {
        const a = actions[s];
        if (a.type !== "meld") continue;
        for (const c of a.cards) {
          this.hands[s].splice(this.hands[s].indexOf(c), 1);
        }
        this.discard.push(...a.cards);
        let drawn = null;
        for (let i = 0; i < cfg.meldRefill; i++) drawn = this._draw(events);
        if (drawn) this.hands[s].push(drawn);
        this.record.melds++;
        this.record.meldCards += a.cards.length;
        for (const c of a.cards) this.discardLog.push({ round: this.round, seat: s, card: c, via: "meld" });
        events.push({ t: "meld", seat: s, block: a.block, size: a.cards.length, drew: !!drawn });
        this._check(`R${this.round} P${s + 1}メルド後`);
      }

      // 2) 反転宣言(座席順): 一匹狼を捨てて(-1)判定反転をトグル。
      //    同時に出した勝負カードは通常の順位勝負に参加する
      for (let s = 0; s < cfg.players; s++) {
        const a = actions[s];
        if (a.type !== "reversal") continue;
        this.hands[s].splice(this.hands[s].indexOf(a.lone), 1);
        this.discard.push(a.lone);
        this.discardLog.push({ round: this.round, seat: s, card: a.lone, via: "reversal" });
        this.reversed = !this.reversed;
        this.record.reversals++;
        events.push({ t: "reversal", seat: s, card: a.lone, nowReversed: this.reversed });
        this._check(`R${this.round} P${s + 1}反転後`);
      }
      const reversed_ = this.reversed;

      // 勝負参加カード: 通常出し(一匹狼の「ふつうに出す」を含む)+ 反転の同時出し
      const contenders = [];
      actions.forEach((a, s) => {
        if (a.type === "play") contenders.push({ seat: s, card: a.card });
        else if (a.type === "reversal" && a.card != null) contenders.push({ seat: s, card: a.card });
      });

      // 3) 順位勝負(1位が同率なら引き分け=無効試合)
      let winner = null;
      if (contenders.length > 0) {
        this.record.battles++;
        const ranked = contenders
          .map((p) => ({ ...p, rank: topic.rank(p.card) }))
          .sort((x, y) => (reversed_ ? y.rank - x.rank : x.rank - y.rank));

        const tiedAtTop = ranked.length >= 2 && ranked[1].rank === ranked[0].rank;
        if (tiedAtTop) {
          // 無効試合: カードは手札に差し戻し。勝者なし・補充なし
          this.record.voids++;
          events.push({ t: "void", ranked, reversed: reversed_ });
        } else {
          winner = ranked[0].seat;
          // 手札から除去 → 敗者が先に補充 → その後で捨て札へ(自分の出した札は引き戻せない)
          for (const p of contenders) {
            this.hands[p.seat].splice(this.hands[p.seat].indexOf(p.card), 1);
          }
          const redrew = [];
          if (cfg.losersRedraw) {
            for (const p of contenders) {
              if (p.seat !== winner) {
                const d = this._draw(events);
                if (d) { this.hands[p.seat].push(d); redrew.push(p.seat); }
              }
            }
          }
          for (const p of contenders) {
            this.discard.push(p.card);
            this.discardLog.push({ round: this.round, seat: p.seat, card: p.card, via: "battle" });
          }
          events.push({
            t: "battle", ranked, winner, reversed: reversed_,
            solo: contenders.length === 1, redrew,
          });
          if (cfg.winnerPush && this.hands[winner].length > 0) {
            this.pendingPush = { seat: winner };
          }
        }
      } else {
        events.push({ t: "noBattle" });
      }

      this._check(`R${this.round} 判定後`);
      this._lastWinner = winner;
      this._lastActions = actions;
      return { events, pendingPush: this.pendingPush };
    }

    // 押し付けの適用(pendingPush の座席が target に card を渡す)
    applyPush(target, card) {
      if (!this.pendingPush) throw new InvariantError("押し付け不要の場面");
      const from = this.pendingPush.seat;
      if (target === from || target < 0 || target >= this.cfg.players) {
        throw new InvariantError(`不正な押し付け先: P${from + 1}→P${target + 1}`);
      }
      const hand = this.hands[from];
      if (!hand.includes(card)) {
        throw new InvariantError(`手札にないカードを押し付けた: ${card}`);
      }
      hand.splice(hand.indexOf(card), 1);
      this.hands[target].push(card);
      this.record.pushesGiven[from]++;
      this.record.pushesTaken[target]++;
      this._lastPusher = from;
      this.pendingPush = null;
      this._check(`R${this.round} 押し付け後`);
      return { t: "push", from, to: target, card };
    }

    // ラウンド終了処理: 勝敗判定 → お題を進める
    endRound() {
      if (this.pendingPush) throw new InvariantError("押し付け未処理でendRound");
      const empty = [];
      for (let s = 0; s < this.cfg.players; s++) {
        if (this.hands[s].length === 0) empty.push(s);
      }
      if (empty.length > 0) {
        this.over = true;
        this.winner = empty[0]; // 同時なら座席順
        const a = this._lastActions && this._lastActions[this.winner];
        if (a && a.type === "meld") this.winType = "meld";
        else if (this._lastPusher === this.winner) this.winType = "push"; // 最後の1枚を押し付けて上がり
        else if (a && a.type === "reversal" && this._lastWinner !== this.winner) this.winType = "lone"; // 反転宣言だけで0枚に
        else this.winType = "battle"; // 最後の1枚を出して1位(押し付ける手札なし)
        this.record.winsBy[this.winner]++;
        return { over: true, winner: this.winner, winType: this.winType };
      }
      if (this.round >= this.cfg.maxRounds) {
        // 保険(シミュレーションでは未到達)。手札最少を勝者とする
        this.over = true;
        const counts = this.handCounts;
        this.winner = counts.indexOf(Math.min(...counts));
        this.winType = "timeout";
        return { over: true, winner: this.winner, winType: "timeout" };
      }
      this.usedTopics.push(this.topicQueue.shift());
      this._nextTopic();
      return { over: false };
    }
  }

  OO.CONFIG = CONFIG;
  OO.Game = Game;
  OO.InvariantError = InvariantError;
  OO.legalMelds = legalMelds;
  OO.quality = quality;
  OO.makeRng = makeRng;
})(globalThis);
