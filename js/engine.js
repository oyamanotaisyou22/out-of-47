/* =========================================================================
 * OUT of 47 — ゲームエンジン(v5ルール)
 *
 * sim/v5/game_v5.py の忠実移植。ラウンドの処理順・カード移動順を変えないこと。
 *   1. 全員が同時に行動(カード1枚 or 同ブロック4枚以上のメルド)
 *   2. メルドを座席順に処理(N枚捨てて山から1枚 = 実質-(N-1))
 *   3. 一匹狼が出ていれば判定反転。出した本人は勝負に参加せず-1
 *   4. 順位勝負: 1位は-2(出した1枚+押し付け1枚)、他は±0(補充)
 *   5. 手札0枚で勝利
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

      // お題キュー(尽きたら使用済みを再シャッフル)
      this.topicQueue = this.rng.shuffle([...TOPICS]);
      this.usedTopics = [];
      this.round = 0;
      this.over = false;
      this.winner = null;
      this.winType = null;
      this.pendingPush = null;        // {seat} 押し付け待ち

      this.record = {
        melds: 0, meldCards: 0, reversals: 0, battles: 0,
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
    viewFor(seat) {
      const oppBlocks = this.hands.map((h) => {
        const m = {};
        for (const c of h) m[BLOCK_OF[c]] = (m[BLOCK_OF[c]] || 0) + 1;
        return m;
      });
      return {
        seat,
        hand: [...this.hands[seat]],
        handCounts: this.handCounts,
        oppBlocks,
        topic: this.topic,
        upcoming: this.upcoming,
        deckCount: this.deck.length,
        discard: [...this.discard],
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
        events.push({ t: "meld", seat: s, block: a.block, size: a.cards.length, drew: !!drawn });
        this._check(`R${this.round} P${s + 1}メルド後`);
      }

      // 2) 一匹狼 → 判定反転(本人は勝負に参加せず-1)
      const played = [];
      actions.forEach((a, s) => { if (a.type === "play") played.push({ seat: s, card: a.card }); });
      const lones = played.filter((p) => BLOCK_OF[p.card] === "L");
      const reversed_ = cfg.loneReversal && lones.length > 0;
      if (reversed_) {
        this.record.reversals++;
        for (const p of lones) {
          this.hands[p.seat].splice(this.hands[p.seat].indexOf(p.card), 1);
          this.discard.push(p.card);
        }
        events.push({ t: "reversal", by: lones.map((p) => ({ seat: p.seat, card: p.card })) });
      }
      const contenders = cfg.loneReversal
        ? played.filter((p) => BLOCK_OF[p.card] !== "L")
        : played;

      // 3) 順位勝負
      let winner = null;
      if (contenders.length > 0) {
        this.record.battles++;
        const ranked = contenders
          .map((p) => ({ ...p, rank: topic.rank(p.card) }))
          .sort((x, y) => (reversed_ ? y.rank - x.rank : x.rank - y.rank));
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
        for (const p of contenders) this.discard.push(p.card);

        events.push({
          t: "battle", ranked, winner, reversed: reversed_,
          solo: contenders.length === 1, redrew,
        });

        if (cfg.winnerPush && this.hands[winner].length > 0) {
          this.pendingPush = { seat: winner };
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
        else if (a && a.type === "play" && BLOCK_OF[a.card] === "L") this.winType = "lone";
        else if (this._lastPusher === this.winner) this.winType = "push"; // 最後の1枚を押し付けて上がり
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
