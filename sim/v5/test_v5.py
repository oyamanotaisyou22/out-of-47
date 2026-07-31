"""v5エンジンの単体テスト。

    python3 -m unittest test_v5 -v
"""

import random
import sys
import unittest
from dataclasses import replace
from pathlib import Path
from typing import List, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from cards import ALL_CARDS, BLOCK_CARDS, BLOCK_OF, LONE, LONE_BLOCK, NUM_CARDS  # noqa: E402
from game_v5 import (  # noqa: E402
    MELD, PLAY, ActionV5, GameV5, legal_melds_v5, play_game_v5,
)
from rules_v5 import BASE_V5, InvariantV5, RuleV5, beats, make_topic, quality  # noqa: E402
from strategies_v5 import STRATEGIES_V5, make_factory_v5  # noqa: E402

CFG = replace(BASE_V5, initial_hand=7, meld_min=4, meld_refill=1)


class Scripted:
    plans: dict = {}
    pushes: dict = {}

    def __init__(self, seat, rng):
        self.seat = seat
        self.rng = rng
        self.queue = list(Scripted.plans.get(seat, []))

    def choose_action(self, view):
        if not self.queue:
            return ActionV5(kind=PLAY, card=view.hand[0])
        return self.queue.pop(0)

    def choose_push(self, view) -> Tuple[int, str]:
        fn = Scripted.pushes.get(self.seat)
        if fn:
            return fn(view)
        # 既定は末尾寄りの座席へ。P1(seat 0)の手札枚数を検証するテストを汚さないため
        target = max(s for s in range(view.rules.players) if s != view.seat)
        return target, view.hand[0]


def build(hands: List[List[str]], topic, cfg=CFG, deck=None):
    used = {c for h in hands for c in h}
    assert len(used) == sum(len(h) for h in hands), "テストの手札にカードの重複がある"
    strategies = [Scripted(s, random.Random(s)) for s in range(cfg.players)]
    game = GameV5(seed=1, strategies=strategies, cfg=cfg)
    game.hands = [list(h) for h in hands]
    game.deck = list(deck) if deck is not None else [c for c in ALL_CARDS if c not in used]
    game.discard = []
    game.upcoming = [topic] + game.upcoming[1:]
    game._check("テスト初期化")
    return game


def topic_ranking(order):
    """order のカードを1位から順に並べたお題。"""
    from cards import Topic
    rest = [c for c in ALL_CARDS if c not in order]
    return Topic("t", {c: i + 1 for i, c in enumerate(list(order) + rest)})


class Base(unittest.TestCase):
    def setUp(self):
        Scripted.plans = {}
        Scripted.pushes = {}

    def tearDown(self):
        Scripted.plans = {}
        Scripted.pushes = {}


class TestBattle(Base):
    def test_winner_sheds_two_and_others_stay(self):
        """1位は -2(出した1枚 + 押し付け1枚)、それ以外は ±0。"""
        topic = topic_ranking(["東京", "大阪", "福岡", "長野"])
        hands = [["東京", "青森", "岩手"], ["大阪", "滋賀", "京都"],
                 ["福岡", "佐賀", "熊本"], ["長野", "富山", "石川"]]
        game = build(hands, topic)
        Scripted.plans = {s: [ActionV5(kind=PLAY, card=hands[s][0])] for s in range(4)}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        Scripted.pushes = {0: lambda v: (1, "青森")}

        game.play_round()
        # P1: 3枚 - 東京 - 青森 = 1枚 / P2: 3 - 大阪 + 補充 + 青森 = 4枚 / P3,P4: 3枚のまま
        self.assertEqual([len(h) for h in game.hands], [1, 4, 3, 3])
        self.assertIn("青森", game.hands[1])
        self.assertNotIn("東京", game.hands[0])

    def test_push_target_receives_the_card(self):
        topic = topic_ranking(["東京"])
        hands = [["東京", "青森", "岩手"], ["大阪", "滋賀", "京都"],
                 ["福岡", "佐賀", "熊本"], ["長野", "富山", "石川"]]
        game = build(hands, topic)
        Scripted.plans = {s: [ActionV5(kind=PLAY, card=hands[s][0])] for s in range(4)}
        Scripted.pushes = {0: lambda v: (2, "岩手")}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        game.play_round()
        self.assertIn("岩手", game.hands[2])
        self.assertEqual(len(game.hands[2]), 4)

    def test_cannot_push_to_self(self):
        topic = topic_ranking(["東京"])
        hands = [["東京", "青森", "岩手"], ["大阪", "滋賀", "京都"],
                 ["福岡", "佐賀", "熊本"], ["長野", "富山", "石川"]]
        game = build(hands, topic)
        Scripted.plans = {s: [ActionV5(kind=PLAY, card=hands[s][0])] for s in range(4)}
        Scripted.pushes = {0: lambda v: (0, "青森")}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        with self.assertRaises(InvariantV5):
            game.play_round()

    def test_winner_with_no_cards_left_wins_without_pushing(self):
        topic = topic_ranking(["東京", "大阪"])
        hands = [["東京"], ["大阪", "滋賀"], ["福岡", "佐賀"], ["長野", "富山"]]
        game = build(hands, topic)
        Scripted.plans = {s: [ActionV5(kind=PLAY, card=hands[s][0])] for s in range(4)}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        self.assertTrue(game.play_round())
        self.assertEqual(game.record.winner, 0)
        self.assertEqual(game.hands[0], [])


class TestLoneReversal(Base):
    def test_lone_card_reverses_the_round(self):
        """一匹狼が出されると、順位の悪いカードが勝つ。"""
        topic = topic_ranking(["東京", "大阪", "福岡"])
        hands = [["北海道", "青森", "岩手"], ["東京", "滋賀", "京都"],
                 ["大阪", "佐賀", "熊本"], ["福岡", "富山", "石川"]]
        game = build(hands, topic)
        Scripted.plans = {
            0: [ActionV5(kind=PLAY, card="北海道")],
            1: [ActionV5(kind=PLAY, card="東京")],
            2: [ActionV5(kind=PLAY, card="大阪")],
            3: [ActionV5(kind=PLAY, card="福岡")],
        }
        Scripted.pushes = {3: lambda v: (0, "富山")}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        game.play_round()
        self.assertEqual(game.record.reversals, 1)
        # 反転により、3人の中で最下位だった福岡(P4)が勝つ
        self.assertIn("富山", game.hands[0])
        self.assertEqual(len(game.hands[3]), 1)

    def test_lone_player_does_not_compete_and_sheds_one(self):
        topic = topic_ranking(["北海道", "東京"])
        hands = [["北海道", "青森", "岩手"], ["東京", "滋賀", "京都"],
                 ["大阪", "佐賀", "熊本"], ["福岡", "富山", "石川"]]
        game = build(hands, topic)
        Scripted.plans = {
            0: [ActionV5(kind=PLAY, card="北海道")],
            1: [ActionV5(kind=PLAY, card="東京")],
            2: [ActionV5(kind=PLAY, card="大阪")],
            3: [ActionV5(kind=PLAY, card="福岡")],
        }
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        game.play_round()
        # 北海道は1位の順位を持つが、出した本人は勝負に参加せず1枚減るだけ
        self.assertEqual(len(game.hands[0]), 2)
        self.assertNotIn("北海道", game.hands[0])
        self.assertIn("北海道", game.discard)

    def test_reversal_can_be_disabled(self):
        cfg = replace(CFG, lone_reversal=False)
        topic = topic_ranking(["東京", "大阪", "福岡"])
        hands = [["北海道", "青森", "岩手"], ["東京", "滋賀", "京都"],
                 ["大阪", "佐賀", "熊本"], ["福岡", "富山", "石川"]]
        game = build(hands, topic, cfg=cfg)
        Scripted.plans = {
            0: [ActionV5(kind=PLAY, card="北海道")],
            1: [ActionV5(kind=PLAY, card="東京")],
            2: [ActionV5(kind=PLAY, card="大阪")],
            3: [ActionV5(kind=PLAY, card="福岡")],
        }
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        game.play_round()
        self.assertEqual(game.record.reversals, 0)


class TestMeld(Base):
    def test_meld_sheds_cards_and_refills(self):
        topic = topic_ranking(["東京"])
        hands = [["東京", "千葉", "埼玉", "群馬", "大阪"], ["滋賀", "京都", "奈良"],
                 ["福岡", "佐賀", "熊本"], ["長野", "富山", "石川"]]
        game = build(hands, topic)
        Scripted.plans = {0: [ActionV5(kind=MELD, block="A", size=4)]}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        game.play_round()
        # 5枚 - 4枚(メルド) + 1枚(補充) = 2枚
        self.assertEqual(len(game.hands[0]), 2)
        self.assertEqual(game.record.melds, 1)
        self.assertEqual(game.record.meld_cards, 4)

    def test_meld_without_refill(self):
        cfg = replace(CFG, meld_refill=0)
        topic = topic_ranking(["東京"])
        hands = [["東京", "千葉", "埼玉", "群馬", "大阪"], ["滋賀", "京都", "奈良"],
                 ["福岡", "佐賀", "熊本"], ["長野", "富山", "石川"]]
        game = build(hands, topic, cfg=cfg)
        Scripted.plans = {0: [ActionV5(kind=MELD, block="A", size=4)]}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        game.play_round()
        self.assertEqual(len(game.hands[0]), 1)

    def test_lone_cards_never_form_a_meld(self):
        hand = ["北海道", "沖縄", "東京", "大阪", "福岡", "佐賀", "長崎"]
        self.assertNotIn(LONE_BLOCK, legal_melds_v5(hand, CFG))

    def test_meld_needs_meld_min(self):
        hand = ["東京", "千葉", "埼玉", "大阪", "京都"]     # Aは3枚
        self.assertEqual(legal_melds_v5(hand, CFG), {})    # meld_min=4 なので不成立
        self.assertEqual(legal_melds_v5(hand, replace(CFG, meld_min=3)), {"A": [3]})

    def test_illegal_meld_is_rejected(self):
        topic = topic_ranking(["東京"])
        hands = [["東京", "千葉", "大阪", "京都", "奈良"], ["滋賀", "兵庫", "和歌山"],
                 ["福岡", "佐賀", "熊本"], ["長野", "富山", "石川"]]
        game = build(hands, topic)
        Scripted.plans = {0: [ActionV5(kind=MELD, block="A", size=4)]}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        with self.assertRaises(InvariantV5):
            game.play_round()


class TestTopics(unittest.TestCase):
    def test_ranks_are_a_permutation(self):
        rng = random.Random(5)
        for i in range(50):
            topic = make_topic(rng, f"t{i}", BASE_V5)
            self.assertEqual(sorted(topic.ranks.values()), list(range(1, 48)))

    def test_focus_block_actually_ranks_better(self):
        """ブロック傾向が実際に順位へ反映されているか。"""
        rng = random.Random(11)
        cfg = replace(BASE_V5, focus_prob=1.0)
        focused_mean, plain_mean = [], []
        for i in range(400):
            topic = make_topic(rng, f"t{i}", cfg)
            focus = topic.topic_id.split("@")[1]
            inside = [topic.rank(c) for c in BLOCK_CARDS[focus]]
            outside = [topic.rank(c) for c in ALL_CARDS
                       if BLOCK_OF[c] not in (focus, LONE_BLOCK)]
            focused_mean.append(sum(inside) / len(inside))
            plain_mean.append(sum(outside) / len(outside))
        self.assertLess(sum(focused_mean) / len(focused_mean),
                        sum(plain_mean) / len(plain_mean) - 4)

    def test_lone_cards_hit_extremes(self):
        """一匹狼が中位に埋もれず、上位/下位に寄ること。"""
        rng = random.Random(13)
        extreme = 0
        for i in range(600):
            topic = make_topic(rng, f"t{i}", BASE_V5)
            for card in LONE:
                r = topic.rank(card)
                if r <= 8 or r >= 40:
                    extreme += 1
        self.assertGreater(extreme / 1200, 0.45)

    def test_beats_and_quality(self):
        self.assertTrue(beats(3, 20, False))
        self.assertTrue(beats(40, 5, True))
        self.assertAlmostEqual(quality(1, False), 1.0)
        self.assertAlmostEqual(quality(47, True), 1.0)


class TestInvariants(unittest.TestCase):
    def test_all_ais_finish_without_violations(self):
        for ai in sorted(STRATEGIES_V5):
            factory = make_factory_v5(ai)
            for seed in range(300):
                rec = play_game_v5(seed, factory, CFG)
                self.assertIsNone(rec.violation, f"{ai} seed={seed}: {rec.violation}")
                self.assertTrue(rec.finished, f"{ai} seed={seed} が決着しなかった")
                self.assertEqual(rec.final_hands[rec.winner], 0)
                for count in rec.final_hands:
                    self.assertGreaterEqual(count, 0)

    def test_card_count_conserved_every_round(self):
        """総枚数47はエンジンが毎ラウンド検証しているが、ログ側からも確認する。"""
        factory = make_factory_v5("heuristic")
        for seed in range(50):
            rec = play_game_v5(seed, factory, CFG, verbose=True)
            for log in rec.rounds_log:
                self.assertLessEqual(sum(log["hands_after"]), NUM_CARDS)
                for count in log["hands_after"]:
                    self.assertGreaterEqual(count, 0)

    def test_hand_stays_bounded(self):
        """押し付けを受け続けても手札が無制限には増えないこと。"""
        factory = make_factory_v5("heuristic")
        worst = max(play_game_v5(seed, factory, CFG).max_hand for seed in range(500))
        self.assertLessEqual(worst, 15, f"手札が{worst}枚まで膨らんだ")


if __name__ == "__main__":
    unittest.main()
