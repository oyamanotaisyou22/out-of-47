"""プレイヤーの意思決定ロジック(指示書2節)。

すべての戦略は PlayerView(公開情報 + 自分の手札)しか参照しない。
相手の手札・山札の並びには一切アクセスできない。
"""

from __future__ import annotations

import random
from statistics import fmean
from typing import Dict, List, Optional, Sequence

from cards import BLOCK_OF, Topic
from game import MELD, PASS, PLAY, Action, PlayerView, legal_melds
from rules import WEAK_QUALITY, pick_limit_for, quality


def _pool_quality(card: str, pool: Sequence[Topic], revolution: bool) -> float:
    """お題プール5つに対する平均的な強さ(0〜1、1が最強)。"""
    if not pool:
        return 0.5
    return fmean(quality(topic.rank(card), revolution) for topic in pool)


def _take_with_block_limit(
    candidates: Sequence[str],
    need: int,
    cfg,
    taken: Optional[Dict[str, int]] = None,
) -> List[str]:
    """候補を順に、ブロック上限を守りながら need 枚まで取る。"""
    counts: Dict[str, int] = dict(taken or {})
    picks: List[str] = []
    for card in candidates:
        if len(picks) >= need:
            break
        block = BLOCK_OF[card]
        if counts.get(block, 0) >= pick_limit_for(block, cfg):
            continue
        counts[block] = counts.get(block, 0) + 1
        picks.append(card)
    return picks


# --- 2-A. ランダムAI(ベースライン) --------------------------------------

class RandomStrategy:
    """重み付けなしのランダム行動。"""

    name = "random"

    MELD_PROB = 0.5
    PASS_PROB = 0.2

    def __init__(self, seat: int, rng: random.Random) -> None:
        self.seat = seat
        self.rng = rng

    def choose_topic(self, view: PlayerView) -> Topic:
        return self.rng.choice(view.topic_pool)

    def choose_action(self, view: PlayerView) -> Action:
        melds = legal_melds(view.hand, view.rules)
        if melds and (not view.can_play or self.rng.random() < self.MELD_PROB):
            block = self.rng.choice(sorted(melds))
            size = max(melds[block])          # 可能な最大枚数を優先
            return Action(kind=MELD, block=block, size=size)
        if not view.can_play:
            return Action(kind=PASS)
        if view.can_pass and self.rng.random() < self.PASS_PROB:
            return Action(kind=PASS)
        return Action(kind=PLAY, card=self.rng.choice(view.hand))

    def choose_discard_picks(
        self, view: PlayerView, meld_block: str, need: int, discard: Sequence[str]
    ) -> List[str]:
        if not discard:
            return []
        target = self.rng.randint(0, need)
        shuffled = list(discard)
        self.rng.shuffle(shuffled)
        return _take_with_block_limit(shuffled, target, view.rules)


# --- 2-B. ヒューリスティックAI(合理的なプレイヤー想定) -------------------

class HeuristicStrategy:
    """順位の良し悪しを見て行動する。革命中は評価軸が反転する。"""

    name = "heuristic"

    HESITATE_PROB = 0.5      # 強い手札でもメルドしてしまう揺らぎ
    DECK_QUALITY = 0.5       # 山からランダムに引いたカードの期待的な強さ

    def __init__(self, seat: int, rng: random.Random) -> None:
        self.seat = seat
        self.rng = rng

    # お題選択:自分の手札で最良の順位を得られるお題を選ぶ
    def choose_topic(self, view: PlayerView) -> Topic:
        def best_quality(topic: Topic) -> float:
            return max(quality(topic.rank(card), view.revolution) for card in view.hand)

        return max(view.topic_pool, key=best_quality)

    def choose_action(self, view: PlayerView) -> Action:
        topic = view.active_topic
        rev = view.revolution
        qualities = {card: quality(topic.rank(card), rev) for card in view.hand}
        melds = legal_melds(view.hand, view.rules)

        # 5枚役が揃っていれば最優先(即勝利)
        for block, sizes in sorted(melds.items()):
            if 5 in sizes:
                return Action(kind=MELD, block=block, size=5)

        # 3・4枚役:今のお題で弱い束なら切り、強ければ温存(揺らぎ50%)
        if melds:
            block = max(sorted(melds), key=lambda b: max(melds[b]))
            size = max(melds[block])
            cards = [c for c in view.hand if BLOCK_OF[c] == block][:size]
            avg = fmean(qualities[c] for c in cards)
            # カードを出せない場面(選択者が勝負に参加できない変種)ではメルドを優先する
            if not view.can_play or avg < WEAK_QUALITY or self.rng.random() < self.HESITATE_PROB:
                return Action(kind=MELD, block=block, size=size)

        if not view.can_play:
            return Action(kind=PASS)

        # パス:出せる中で最良のカードすら下位30%なら見送る
        best_card = max(view.hand, key=lambda c: qualities[c])
        if view.can_pass and qualities[best_card] < WEAK_QUALITY:
            return Action(kind=PASS)

        return Action(kind=PLAY, card=best_card)

    def choose_discard_picks(
        self, view: PlayerView, meld_block: str, need: int, discard: Sequence[str]
    ) -> List[str]:
        if not discard or need <= 0:
            return []
        rev = view.revolution
        pool = view.topic_pool
        scored = sorted(discard, key=lambda c: -_pool_quality(c, pool, rev))

        picks: List[str] = []
        counts: Dict[str, int] = {}

        # ① 同じブロックを(上限内で)優先的に確保する
        same = [c for c in scored if BLOCK_OF[c] == meld_block]
        limit = pick_limit_for(meld_block, view.rules)
        for card in same[:limit]:
            if len(picks) >= need:
                break
            picks.append(card)
            counts[meld_block] = counts.get(meld_block, 0) + 1

        # ② 残りは、山からの期待値より良いカードだけを取る
        rest = [
            c for c in scored
            if c not in picks and _pool_quality(c, pool, rev) > self.DECK_QUALITY
        ]
        picks.extend(
            _take_with_block_limit(rest, need - len(picks), view.rules, taken=counts)
        )
        return picks


STRATEGIES = {
    RandomStrategy.name: RandomStrategy,
    HeuristicStrategy.name: HeuristicStrategy,
}


def make_factory(name: str):
    """play_game に渡す strategy_factory を作る。"""
    try:
        cls = STRATEGIES[name]
    except KeyError:  # pragma: no cover
        raise SystemExit(f"未知の戦略: {name}(選択肢: {', '.join(sorted(STRATEGIES))})")
    return lambda seat, rng: cls(seat, rng)
