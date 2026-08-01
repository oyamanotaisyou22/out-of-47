/* =========================================================================
 * OUT of 47 — CPU AI(v6・3段階)
 *
 *   random    … 無作為(やさしい)
 *   naive     … 現在の判定基準で最強カードを出す/揃えばメルド。
 *               一匹狼は通常カードとしてしか使わない(ふつう)
 *   heuristic … 反転の切り時(不利な盤面を裏返し、裏返した後に強くなる
 *               カードを同時に叩きつける)・押し付け先の選定まで行う(つよい)
 *
 * v6の情報制限: AIも相手の手札の中身は見えない。
 * 参照できるのは viewFor() の公開情報(枚数・捨て札ログ・反転状態)のみ。
 * ========================================================================= */
(function (g) {
  "use strict";
  const OO = (g.OO47 = g.OO47 || {});
  const { BLOCK_OF, legalMelds, quality } = OO;

  // 見えている3お題(現在+先2つ)での平均的な強さ(現在の反転状態で評価)
  function avgQuality(card, view) {
    const topics = [view.topic, ...view.upcoming];
    let s = 0;
    for (const t of topics) s += quality(t.rank(card), view.reversed);
    return s / topics.length;
  }

  function meldCardsOf(hand, block, size) {
    return hand.filter((c) => BLOCK_OF[c] === block).slice(0, size);
  }
  function bestMeld(view) {
    const melds = legalMelds(view.hand, view.cfg);
    const blocks = Object.keys(melds).sort();
    if (!blocks.length) return null;
    let block = blocks[0];
    for (const b of blocks) if (melds[b] > melds[block]) block = b;
    return { block, size: melds[block] };
  }
  // 手札全体(一匹狼含む)から、指定の判定基準で最強のカード
  function bestCard(hand, topic, reversed_) {
    let best = null, bq = -1;
    for (const c of hand) {
      const q = quality(topic.rank(c), reversed_);
      if (q > bq) { bq = q; best = c; }
    }
    return { card: best, q: bq };
  }

  // --- random(やさしい) -------------------------------------------------
  const random = {
    id: "random",
    chooseAction(view) {
      const m = bestMeld(view);
      if (m && view.rng.random() < 0.5) {
        return { type: "meld", block: m.block, cards: meldCardsOf(view.hand, m.block, m.size) };
      }
      const lones = view.hand.filter((c) => BLOCK_OF[c] === "L");
      const others = view.hand.filter((c) => BLOCK_OF[c] !== "L");
      if (lones.length && others.length && view.rng.random() < 0.25) {
        return { type: "reversal", lone: lones[0], card: view.rng.pick(others) };
      }
      return { type: "play", card: view.rng.pick(view.hand) };
    },
    choosePush(view) {
      const targets = [0, 1, 2, 3].filter((s) => s !== view.seat);
      return { target: view.rng.pick(targets), card: view.rng.pick(view.hand) };
    },
  };

  // --- naive(ふつう / 反転を仕掛けない層) --------------------------------
  const naive = {
    id: "naive",
    chooseAction(view) {
      const m = bestMeld(view);
      if (m && m.size - view.cfg.meldRefill >= 2) {
        return { type: "meld", block: m.block, cards: meldCardsOf(view.hand, m.block, m.size) };
      }
      // 現在の判定基準(反転中は最下位が強い)で最強のカードを出す。
      // 一匹狼も順位を持つ通常カードとして扱う
      return { type: "play", card: bestCard(view.hand, view.topic, view.reversed).card };
    },
    choosePush(view) {
      const targets = [0, 1, 2, 3].filter((s) => s !== view.seat);
      return { target: view.rng.pick(targets), card: view.rng.pick(view.hand) };
    },
  };

  // --- heuristic(つよい) ------------------------------------------------
  const REV_BAD = 0.5;    // 今の基準でこの強さ未満なら盤面が不利
  const REV_GOOD = 0.75;  // 裏返した後にこの強さ以上を出せるなら反転を切る

  const heuristic = {
    id: "heuristic",
    chooseAction(view) {
      const cfg = view.cfg;
      const rev = view.reversed;
      const lones = view.hand.filter((c) => BLOCK_OF[c] === "L");
      const others = view.hand.filter((c) => BLOCK_OF[c] !== "L");

      const now = bestCard(view.hand, view.topic, rev);          // 現状の最善(一匹狼含む)

      // メルド: 一度に減る枚数と勝負の期待値を比較
      const m = bestMeld(view);
      if (m) {
        const meldGain = m.size - cfg.meldRefill;
        const battleGain = 2.0 * now.q + (1 - now.q) * 0.5;
        if (meldGain > battleGain) {
          return { type: "meld", block: m.block, cards: meldCardsOf(view.hand, m.block, m.size) };
        }
      }

      // 反転: 今の基準では勝てず、裏返せば強いカードを同時に出せるとき。
      // 相手の一斉提出前に切るため、確実ではないが期待値で判断する
      if (cfg.loneReversal && lones.length && others.length) {
        const flipped = bestCard(others, view.topic, !rev);
        if (now.q < REV_BAD && flipped.q > REV_GOOD) {
          return { type: "reversal", lone: lones[0], card: flipped.card };
        }
      }
      // 手札が一匹狼だけなら反転で捨てる(-1が確定で最速)
      if (cfg.loneReversal && lones.length && !others.length) {
        return { type: "reversal", lone: lones[0], card: lones.length > 1 ? lones[1] : null };
      }

      return { type: "play", card: now.card };
    },
    choosePush(view) {
      // 最も上がりに近い相手を狙う(同数は無作為 — 座席順だと席バイアスを生む)
      const targets = [0, 1, 2, 3].filter((s) => s !== view.seat);
      const low = Math.min(...targets.map((s) => view.handCounts[s]));
      const cands = targets.filter((s) => view.handCounts[s] === low);
      const target = view.rng.pick(cands);
      // 手放して惜しくない = 見えている3お題で最も弱いカード
      let card = view.hand[0], worst = Infinity;
      for (const c of view.hand) {
        const q = avgQuality(c, view);
        if (q < worst) { worst = q; card = c; }
      }
      return { target, card };
    },
  };

  OO.AI = { random, naive, heuristic };
  OO.avgQuality = avgQuality;
})(globalThis);
