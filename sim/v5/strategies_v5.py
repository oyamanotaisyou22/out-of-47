"""v5のAI。

v4との最大の違いは、AIが「相手の手札のブロック構成」を参照して判断すること。
押し付け先の選定と、相手のメルドを助けないカード選びに使う。
"""

from __future__ import annotations

import random
import sys
from pathlib import Path
from statistics import fmean
from typing import Dict, List, Sequence, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from cards import BLOCK_OF, LONE_BLOCK  # noqa: E402
from game_v5 import MELD, PLAY, ActionV5, ViewV5, legal_melds_v5  # noqa: E402
from rules_v5 import quality  # noqa: E402


def _avg_quality(card: str, view: ViewV5) -> float:
    """今のお題と、見えている先のお題での平均的な強さ。"""
    topics = [view.topic] + list(view.upcoming)
    return fmean(quality(t.rank(card), False) for t in topics)


class RandomV5:
    name = "random"
    MELD_PROB = 0.5

    def __init__(self, seat: int, rng: random.Random) -> None:
        self.seat = seat
        self.rng = rng

    def choose_action(self, view: ViewV5) -> ActionV5:
        melds = legal_melds_v5(view.hand, view.rules)
        if melds and self.rng.random() < self.MELD_PROB:
            block = self.rng.choice(sorted(melds))
            return ActionV5(kind=MELD, block=block, size=max(melds[block]))
        return ActionV5(kind=PLAY, card=self.rng.choice(view.hand))

    def choose_push(self, view: ViewV5) -> Tuple[int, str]:
        targets = [s for s in range(view.rules.players) if s != view.seat]
        return self.rng.choice(targets), self.rng.choice(view.hand)


class HeuristicV5:
    """合理的なプレイヤー。

    - 出す:今のお題で最も強いカード。勝てそうにない場面では一匹狼で判定を反転させる
    - メルド:宣言できるなら、その場で減る枚数と勝負の期待値を比べて判断
    - 押し付け:先のお題でも弱いカードを、最も上がりに近い相手へ。相手のメルドは助けない
    """

    name = "heuristic"
    LONE_THRESHOLD = 0.55      # これ未満なら勝ち目が薄いとみなす

    def __init__(self, seat: int, rng: random.Random) -> None:
        self.seat = seat
        self.rng = rng

    def choose_action(self, view: ViewV5) -> ActionV5:
        cfg = view.rules
        normal = [c for c in view.hand if BLOCK_OF[c] != LONE_BLOCK]
        lone = [c for c in view.hand if BLOCK_OF[c] == LONE_BLOCK]

        best_card = None
        best_q = -1.0
        for card in (normal or view.hand):
            q = quality(view.topic.rank(card), False)
            if q > best_q:
                best_card, best_q = card, q

        # メルド:手札から一度に減る枚数と、勝負したときの期待減少を比べる
        melds = legal_melds_v5(view.hand, cfg)
        if melds:
            block = max(sorted(melds), key=lambda b: max(melds[b]))
            size = max(melds[block])
            meld_gain = size - cfg.meld_refill
            # 勝負の期待値: 1位なら2枚、そうでなければ1枚(最下位は引き直しで±0)
            battle_gain = 2.0 * best_q + 1.0 * (1 - best_q) * 0.5
            if meld_gain > battle_gain:
                return ActionV5(kind=MELD, block=block, size=size)

        # 勝ち目が薄いなら、一匹狼を切って判定を反転させる(相手の勝ちを潰しつつ1枚減らす)
        if lone and cfg.lone_reversal and best_q < self.LONE_THRESHOLD:
            return ActionV5(kind=PLAY, card=lone[0])

        return ActionV5(kind=PLAY, card=best_card)

    def choose_push(self, view: ViewV5) -> Tuple[int, str]:
        cfg = view.rules
        # 最も上がりに近い相手(手札が最少)を狙う。
        # 同数のときは無作為に選ぶ(座席番号で決めると席順の有利不利を生む)
        targets = [s for s in range(cfg.players) if s != view.seat]
        low = min(view.hand_counts[s] for s in targets)
        target = self.rng.choice([s for s in targets if view.hand_counts[s] == low])
        target_blocks: Dict[str, int] = view.opponent_blocks[target]

        # 手放して惜しくない順:相手のメルドを助けない > 先のお題で弱い
        def key(card: str):
            block = BLOCK_OF[card]
            held = target_blocks.get(block, 0)
            feeds = block != LONE_BLOCK and held >= cfg.meld_min - 1
            return (feeds, _avg_quality(card, view))

        card = min(view.hand, key=key)
        return target, card


class NaiveV5(HeuristicV5):
    """v4水準のプレイヤー。

    「今のお題で一番強いカードを出す」「揃ったらメルドする」までは合理的にこなすが、
    v5で新しく増えた判断(押し付け先の選定・一匹狼を切るタイミング)は行わない。
    ヒューリスティックAIとの勝率差が、そのまま新しい判断層が生む技量差になる。
    """

    name = "naive"

    def choose_action(self, view: ViewV5) -> ActionV5:
        cfg = view.rules
        melds = legal_melds_v5(view.hand, cfg)
        if melds:
            block = max(sorted(melds), key=lambda b: max(melds[b]))
            size = max(melds[block])
            if size - cfg.meld_refill >= 2:
                return ActionV5(kind=MELD, block=block, size=size)
        best = max(view.hand, key=lambda c: quality(view.topic.rank(c), False))
        return ActionV5(kind=PLAY, card=best)

    def choose_push(self, view: ViewV5) -> Tuple[int, str]:
        targets = [s for s in range(view.rules.players) if s != view.seat]
        return self.rng.choice(targets), self.rng.choice(view.hand)


STRATEGIES_V5 = {
    RandomV5.name: RandomV5,
    NaiveV5.name: NaiveV5,
    HeuristicV5.name: HeuristicV5,
}


def make_factory_v5(name: str):
    cls = STRATEGIES_V5[name]
    return lambda seat, rng: cls(seat, rng)
