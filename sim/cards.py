"""カード構成(47枚)とお題の生成。

お題の順位はランダム生成である。ルール(仕組み)の検証が目的であり、
都道府県の実統計は使わない(指示書0節)。
"""

from __future__ import annotations

import random
from dataclasses import dataclass
from typing import Dict, List, Sequence, Tuple

# --- ブロック定義 ---------------------------------------------------------

BLOCK_A: Tuple[str, ...] = (
    "青森", "岩手", "宮城", "秋田", "山形", "福島",
    "茨城", "栃木", "群馬", "埼玉", "千葉", "東京", "神奈川",
)  # 13
BLOCK_B: Tuple[str, ...] = (
    "新潟", "富山", "石川", "福井", "山梨", "長野", "岐阜", "静岡", "愛知",
)  # 9
BLOCK_C: Tuple[str, ...] = (
    "三重", "滋賀", "京都", "大阪", "兵庫", "奈良", "和歌山",
    "鳥取", "島根", "岡山", "広島", "山口",
)  # 12
BLOCK_D: Tuple[str, ...] = (
    "徳島", "香川", "愛媛", "高知",
    "福岡", "佐賀", "長崎", "熊本", "大分", "宮崎", "鹿児島",
)  # 11
LONE: Tuple[str, ...] = ("北海道", "沖縄")  # 2(個体識別する)

LONE_BLOCK = "LONE"

BLOCK_CARDS: Dict[str, Tuple[str, ...]] = {
    "A": BLOCK_A,
    "B": BLOCK_B,
    "C": BLOCK_C,
    "D": BLOCK_D,
    LONE_BLOCK: LONE,
}

# メルドを作れるブロック(一匹狼は2枚しかないので3枚役に届かない)
MELDABLE_BLOCKS: Tuple[str, ...] = ("A", "B", "C", "D")

ALL_CARDS: Tuple[str, ...] = tuple(
    card for block in ("A", "B", "C", "D", LONE_BLOCK) for card in BLOCK_CARDS[block]
)

BLOCK_OF: Dict[str, str] = {
    card: block for block, cards in BLOCK_CARDS.items() for card in cards
}

NUM_CARDS = len(ALL_CARDS)  # 47

assert NUM_CARDS == 47, NUM_CARDS
assert len(set(ALL_CARDS)) == 47


# --- お題 -----------------------------------------------------------------

@dataclass(frozen=True, eq=False)   # 同一性で比較する(ranks が dict のためハッシュ不可)
class Topic:
    """1つのお題。47枚それぞれに 1〜47 の重複しない順位を持つ。"""

    topic_id: str
    ranks: Dict[str, int]

    def rank(self, card: str) -> int:
        return self.ranks[card]

    def __repr__(self) -> str:  # pragma: no cover - ログ用
        return f"<{self.topic_id}>"


def generate_topics(rng: random.Random, count: int = 50) -> List[Topic]:
    """お題を count 個生成する。各お題は 47 枚のランダムな順列。"""
    topics: List[Topic] = []
    for i in range(count):
        order = list(ALL_CARDS)
        rng.shuffle(order)
        ranks = {card: pos + 1 for pos, card in enumerate(order)}
        topics.append(Topic(f"topic_{i + 1:03d}", ranks))
    return topics


class TopicDeck:
    """お題デッキ。尽きたら使用済みを再シャッフルして使い回す(ルール11節)。"""

    def __init__(self, topics: Sequence[Topic], rng: random.Random) -> None:
        self._rng = rng
        self._pending: List[Topic] = list(topics)
        self._rng.shuffle(self._pending)
        self._used: List[Topic] = []
        self.reshuffles = 0

    def draw(self) -> Topic:
        if not self._pending:
            if not self._used:  # pragma: no cover - お題0個は準備段階で弾く
                raise RuntimeError("お題デッキが空")
            self._pending = self._used
            self._used = []
            self._rng.shuffle(self._pending)
            self.reshuffles += 1
        topic = self._pending.pop()
        self._used.append(topic)
        return topic


def deal(rng: random.Random, players: int, hand_size: int) -> Tuple[List[List[str]], List[str]]:
    """シャッフルして配札する。戻り値は (各プレイヤーの手札, 山札)。"""
    deck = list(ALL_CARDS)
    rng.shuffle(deck)
    hands: List[List[str]] = []
    for _ in range(players):
        hands.append([deck.pop() for _ in range(hand_size)])
    return hands, deck


def block_counts(hand: Sequence[str]) -> Dict[str, int]:
    """手札のブロック別枚数。"""
    counts: Dict[str, int] = {}
    for card in hand:
        block = BLOCK_OF[card]
        counts[block] = counts.get(block, 0) + 1
    return counts
