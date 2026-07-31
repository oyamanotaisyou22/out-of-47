"""v5(再設計版)のルール設定とお題生成。

v4からの設計変更点は simulation_report.md の検証結果に対応する:
  - お題選択者を廃止 → 座席バイアス(P2不利, χ²=30.4)の原因を除去
  - 1位が手札1枚を相手に押し付ける → 「相手への働きかけ」を実装
  - お題にブロック傾向を持たせ、相手の手札の色を公開 → 読み合いを成立させる
  - メルドを「手札を捨てる手段」に変更 → 常に±0で死んでいた役を主要な勝ち筋にする
  - 一匹狼を「判定反転カード」に変更 → 84%の試合で発動しなかった革命を置き換える
"""

from __future__ import annotations

import random
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from cards import ALL_CARDS, BLOCK_CARDS, LONE, LONE_BLOCK, NUM_CARDS, Topic  # noqa: E402

MELDABLE = ("A", "B", "C", "D")


@dataclass(frozen=True)
class RuleV5:
    # 以下の既定値は simulate_v5.py --sweep での総当たり結果から確定したもの。
    # 決着10.3ラウンド / 座席公平 / 全機構が8割以上の試合で発動する組み合わせ。
    players: int = 4
    initial_hand: int = 7

    meld_min: int = 4          # メルドに必要な同ブロックの枚数
    meld_refill: int = 1       # メルド後に山から引く枚数(実質 -3枚)

    winner_push: bool = True   # 1位が手札から1枚選んで相手に渡す
    losers_redraw: bool = True # 1位以外は出した1枚を山から補充する(±0)
    last_place_penalty: int = 0  # 最下位が追加で山から引く枚数
    lone_reversal: bool = True # 一匹狼を出すとそのラウンドの判定が反転(本人は勝負不参加)

    preview: int = 2           # 先の何ラウンド分のお題が見えるか
    focus_prob: float = 0.67   # お題が特定ブロックに偏る確率
    focus_weight: float = 4.0  # 偏りの強さ
    lone_extreme: float = 12.0 # 一匹狼が極端値に寄る強さ

    max_rounds: int = 500


BASE_V5 = RuleV5()


class InvariantV5(RuntimeError):
    """v5の不変条件違反。"""


def make_topic(rng: random.Random, topic_id: str, cfg: RuleV5) -> Topic:
    """ブロック傾向を持つお題を作る。

    ルールブック11節の「北海道・沖縄が極端値になりやすいジャンルを多めに採用する」
    という選定方針を、重み付きランダム順列で再現する。
    一匹狼は最上位側か最下位側のどちらかに強く寄る。
    """
    weights: Dict[str, float] = {card: 1.0 for card in ALL_CARDS}

    focus: Optional[str] = None
    if rng.random() < cfg.focus_prob:
        focus = rng.choice(MELDABLE)
        for card in BLOCK_CARDS[focus]:
            weights[card] = cfg.focus_weight

    for card in LONE:
        weights[card] = cfg.lone_extreme if rng.random() < 0.5 else 1.0 / cfg.lone_extreme

    # Efraimidis-Spirakis の重み付きランダム順列
    keys = {card: rng.random() ** (1.0 / weights[card]) for card in ALL_CARDS}
    order = sorted(ALL_CARDS, key=lambda c: -keys[c])
    ranks = {card: i + 1 for i, card in enumerate(order)}
    return Topic(f"{topic_id}{'@' + focus if focus else ''}", ranks)


def generate_topics(rng: random.Random, count: int, cfg: RuleV5) -> List[Topic]:
    return [make_topic(rng, f"t{i + 1:03d}", cfg) for i in range(count)]


def quality(rank: int, reversed_round: bool) -> float:
    """順位の強さを0〜1に正規化する。1.0が最強。"""
    if reversed_round:
        return (rank - 1) / (NUM_CARDS - 1)
    return (NUM_CARDS - rank) / (NUM_CARDS - 1)


def beats(rank_a: int, rank_b: int, reversed_round: bool) -> bool:
    return rank_a > rank_b if reversed_round else rank_a < rank_b
