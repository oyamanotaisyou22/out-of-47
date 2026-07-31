"""ルール設定と判定ヘルパ。

ルールブック v4 の数値・分岐はすべてここに集約する。
ルール変種の比較は RuleConfig のフィールドを差し替えるだけで行えるようにする。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Sequence

from cards import BLOCK_OF, LONE_BLOCK, NUM_CARDS


@dataclass(frozen=True)
class RuleConfig:
    """v4 のルール設定。既定値がルールブックそのまま。"""

    players: int = 4
    initial_hand: int = 5
    hand_limit: int = 5           # ★不変条件:手札は常に 0〜hand_limit
    pool_size: int = 5            # 常時公開されるお題の数
    topic_count: int = 50         # 用意するお題の総数

    # メルド精算:1回の精算につき同じブロックを捨て札から何枚まで選べるか
    #   1以上 = その枚数まで / 0 = 無制限 / 負 = 捨て札から一切選べない
    meld_block_limit: int = 1
    # 一匹狼(北海道・沖縄)はブロック上限の対象外か
    lone_exempt_block_limit: bool = True

    # 4枚役の革命トグルを、宣言された「そのラウンドの順位勝負」から適用するか
    revolution_same_round: bool = True

    # ラウンド開始時、山札がこの枚数以下なら捨て札を戻す
    reshuffle_threshold: int = 4

    # 連続パス禁止
    allow_consecutive_pass: bool = False

    # 5枚役を即上がりとするか(False なら3・4枚役と同じ「見送り+精算」)
    five_meld_instant_win: bool = True

    # お題の決め方: "chooser"(持ち回りの選択者が選ぶ)/ "random"(無作為)
    topic_selection: str = "chooser"
    # 選択者が、自分で選んだお題の順位勝負に参加できるか
    chooser_may_play: bool = True

    # 異常検出用の打ち切り
    max_rounds: int = 1000


BASE_RULES = RuleConfig()

# ヒューリスティックAIが「弱い」と見なす閾値(下位30%)
WEAK_QUALITY = 0.30


class InvariantViolation(RuntimeError):
    """不変条件(手札0〜5枚 / 総枚数47)の違反。即座に検出する。"""


def quality(rank: int, revolution: bool, n: int = NUM_CARDS) -> float:
    """順位を「強さ」0.0〜1.0 に正規化する。1.0 が最強。

    平常時は1位(rank=1)が最強、革命中は最下位(rank=n)が最強。
    """
    if revolution:
        return (rank - 1) / (n - 1)
    return (n - rank) / (n - 1)


def beats(rank_a: int, rank_b: int, revolution: bool) -> bool:
    """a が b に勝つか。順位はカードごとにユニークなので同着は起きない。"""
    return rank_a > rank_b if revolution else rank_a < rank_b


def pick_limit_for(block: str, cfg: RuleConfig) -> int:
    """精算時、そのブロックを捨て札から何枚まで選べるか。"""
    if cfg.meld_block_limit < 0:
        return 0
    if cfg.meld_block_limit == 0:
        return NUM_CARDS
    if block == LONE_BLOCK and cfg.lone_exempt_block_limit:
        return NUM_CARDS
    return cfg.meld_block_limit


def validate_picks(picks: Sequence[str], cfg: RuleConfig) -> None:
    """捨て札からの選択がブロック上限を守っているか検証する。"""
    counts: Dict[str, int] = {}
    for card in picks:
        block = BLOCK_OF[card]
        counts[block] = counts.get(block, 0) + 1
    for block, count in counts.items():
        limit = pick_limit_for(block, cfg)
        if count > limit:
            raise InvariantViolation(
                f"精算のブロック上限違反: block={block} 選択={count} 上限={limit}"
            )
