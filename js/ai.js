/* =========================================================================
 * OUT of 47 — CPU AI(3段階)
 *
 * sim/v5/strategies_v5.py の移植。難易度=検証済みの技量ラダー:
 *   random    … 無作為(やさしい)
 *   naive     … v4水準: 最強カードを出す/揃えばメルド。押し付けは無作為(ふつう)
 *   heuristic … 押し付け先の選定・一匹狼の切り時まで行う(つよい)
 * すべて viewFor() の公開情報+自分の手札のみを参照する。
 * ========================================================================= */
(function (g) {
  "use strict";
  const OO = (g.OO47 = g.OO47 || {});
  const { BLOCK_OF, legalMelds, quality } = OO;

  // 見えている3お題(現在+先2つ)での平均的な強さ
  function avgQuality(card, view) {
    const topics = [view.topic, ...view.upcoming];
    let s = 0;
    for (const t of topics) s += quality(t.rank(card), false);
    return s / topics.length;
  }

  function meldCardsOf(hand, block, size) {
    return hand.filter((c) => BLOCK_OF[c] === block).slice(0, size);
  }

  function bestMeld(view) {
    const melds = legalMelds(view.hand, view.cfg);
    const blocks = Object.keys(melds).sort();
    if (blocks.length === 0) return null;
    let block = blocks[0];
    for (const b of blocks) if (melds[b] > melds[block]) block = b;
    return { block, size: melds[block] };
  }

  // --- random(やさしい) -------------------------------------------------
  const random = {
    id: "random",
    chooseAction(view) {
      const m = bestMeld(view);
      if (m && view.rng.random() < 0.5) {
        return { type: "meld", block: m.block, cards: meldCardsOf(view.hand, m.block, m.size) };
      }
      return { type: "play", card: view.rng.pick(view.hand) };
    },
    choosePush(view) {
      const targets = [0, 1, 2, 3].filter((s) => s !== view.seat);
      return { target: view.rng.pick(targets), card: view.rng.pick(view.hand) };
    },
  };

  // --- naive(ふつう / v4水準) -------------------------------------------
  const naive = {
    id: "naive",
    chooseAction(view) {
      const m = bestMeld(view);
      if (m && m.size - view.cfg.meldRefill >= 2) {
        return { type: "meld", block: m.block, cards: meldCardsOf(view.hand, m.block, m.size) };
      }
      let best = view.hand[0], bq = -1;
      for (const c of view.hand) {
        const q = quality(view.topic.rank(c), false);
        if (q > bq) { bq = q; best = c; }
      }
      return { type: "play", card: best };
    },
    choosePush(view) {
      const targets = [0, 1, 2, 3].filter((s) => s !== view.seat);
      return { target: view.rng.pick(targets), card: view.rng.pick(view.hand) };
    },
  };

  // --- heuristic(つよい) ------------------------------------------------
  const LONE_THRESHOLD = 0.55;

  const heuristic = {
    id: "heuristic",
    chooseAction(view) {
      const cfg = view.cfg;
      const normal = view.hand.filter((c) => BLOCK_OF[c] !== "L");
      const lone = view.hand.filter((c) => BLOCK_OF[c] === "L");
      const pool = normal.length ? normal : view.hand;

      let best = pool[0], bq = -1;
      for (const c of pool) {
        const q = quality(view.topic.rank(c), false);
        if (q > bq) { bq = q; best = c; }
      }

      // メルド: 一度に減る枚数と勝負の期待値を比較(meldMin=4なら実質常にメルド優先)
      const m = bestMeld(view);
      if (m) {
        const meldGain = m.size - cfg.meldRefill;
        const battleGain = 2.0 * bq + (1 - bq) * 0.5;
        if (meldGain > battleGain) {
          return { type: "meld", block: m.block, cards: meldCardsOf(view.hand, m.block, m.size) };
        }
      }

      // 勝ち目が薄ければ一匹狼で判定を反転(相手の勝ちを潰しつつ-1)
      if (lone.length && cfg.loneReversal && bq < LONE_THRESHOLD) {
        return { type: "play", card: lone[0] };
      }
      return { type: "play", card: best };
    },
    choosePush(view) {
      const cfg = view.cfg;
      // 最も上がりに近い相手を狙う(同数は無作為 — 座席順で選ぶと席バイアスを生む)
      const targets = [0, 1, 2, 3].filter((s) => s !== view.seat);
      const low = Math.min(...targets.map((s) => view.handCounts[s]));
      const cands = targets.filter((s) => view.handCounts[s] === low);
      const target = view.rng.pick(cands);
      const tb = view.oppBlocks[target];

      // 手放して惜しくない順: 相手のメルドを助けない > 先のお題でも弱い
      let card = view.hand[0], bestKey = [Infinity, Infinity];
      for (const c of view.hand) {
        const b = BLOCK_OF[c];
        const feeds = b !== "L" && (tb[b] || 0) >= cfg.meldMin - 1 ? 1 : 0;
        const key = [feeds, avgQuality(c, view)];
        if (key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) {
          bestKey = key; card = c;
        }
      }
      return { target, card };
    },
  };

  OO.AI = { random, naive, heuristic };
  OO.avgQuality = avgQuality;
})(globalThis);
