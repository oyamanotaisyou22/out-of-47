"""ゲーム進行の単体テスト。

不変条件(手札0〜5枚・総枚数47)は全テストで検証される(Game._check_invariants)。
"""

import random
import sys
import unittest
from dataclasses import replace
from pathlib import Path
from typing import List, Optional, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from cards import ALL_CARDS, BLOCK_OF, NUM_CARDS, Topic  # noqa: E402
from game import MELD, PASS, PLAY, Action, Game, play_game  # noqa: E402
from rules import BASE_RULES, InvariantViolation  # noqa: E402
from strategies import make_factory  # noqa: E402


def make_topic(name: str, order: Sequence[str]) -> Topic:
    """order のカードを1位から順に並べたお題を作る。"""
    rest = [c for c in ALL_CARDS if c not in order]
    ranks = {card: i + 1 for i, card in enumerate(list(order) + rest)}
    return Topic(name, ranks)


class Scripted:
    """テスト用の台本AI。seat ごとに行動列を与える。"""

    plans: dict = {}
    picks: dict = {}
    topic_choice: Optional[Topic] = None

    def __init__(self, seat: int, rng: random.Random) -> None:
        self.seat = seat
        self.rng = rng
        self.queue = list(Scripted.plans.get(seat, []))

    def choose_topic(self, view):
        choice = Scripted.topic_choice
        # プールは毎ラウンド入れ替わるので、残っていなければ先頭を選ぶ
        if choice is not None and any(t is choice for t in view.topic_pool):
            return choice
        return view.topic_pool[0]

    def choose_action(self, view) -> Action:
        if not self.queue:
            return Action(kind=PLAY, card=view.hand[0])
        step = self.queue.pop(0)
        return step(view) if callable(step) else step

    def choose_discard_picks(self, view, meld_block, need, discard) -> List[str]:
        fn = Scripted.picks.get(self.seat)
        if fn is None:
            return []
        return fn(view, meld_block, need, discard)


def build_game(hands, deck, discard, topic, cfg=BASE_RULES, extra_topics=4):
    """指定した状態のゲームを組み立てる。総枚数47は呼び出し側の責任。"""
    strategies = [Scripted(seat, random.Random(seat)) for seat in range(cfg.players)]
    game = Game(seed=1, strategies=strategies, cfg=cfg)
    game.hands = [list(h) for h in hands]
    game.deck = list(deck)
    game.discard = list(discard)
    game.pool = [topic] + [make_topic(f"filler{i}", []) for i in range(extra_topics)]
    Scripted.topic_choice = topic
    game._check_invariants("テスト初期化")
    return game


def reset_script():
    Scripted.plans = {}
    Scripted.picks = {}
    Scripted.topic_choice = None


class ScriptedTestCase(unittest.TestCase):
    def setUp(self):
        reset_script()

    def tearDown(self):
        reset_script()


# --- 順位勝負 -------------------------------------------------------------

class TestRankBattle(ScriptedTestCase):
    def test_winner_loses_a_card_losers_stay(self):
        topic = make_topic("t", ["東京", "大阪", "福岡", "長野"])
        hands = [["東京", "青森"], ["大阪", "滋賀"], ["福岡", "佐賀"], ["長野", "富山"]]
        used = {c for h in hands for c in h}
        deck = [c for c in ALL_CARDS if c not in used]
        game = build_game(hands, deck, [], topic)
        Scripted.plans = {s: [Action(kind=PLAY, card=hands[s][0])] for s in range(4)}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]

        finished = game.play_round()
        self.assertFalse(finished)
        self.assertEqual([len(h) for h in game.hands], [1, 2, 2, 2])
        self.assertEqual(game.record.battles, 1)
        # 出したカードは全て捨て札へ
        self.assertEqual(set(game.discard), {"東京", "大阪", "福岡", "長野"})

    def test_revolution_reverses_the_winner(self):
        topic = make_topic("t", ["東京", "大阪", "福岡", "長野"])
        hands = [["東京", "青森"], ["大阪", "滋賀"], ["福岡", "佐賀"], ["長野", "富山"]]
        used = {c for h in hands for c in h}
        deck = [c for c in ALL_CARDS if c not in used]
        game = build_game(hands, deck, [], topic)
        game.revolution = True
        Scripted.plans = {s: [Action(kind=PLAY, card=hands[s][0])] for s in range(4)}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]

        game.play_round()
        # 革命中は順位の数字が大きい「長野」(4位)が勝つ
        self.assertEqual([len(h) for h in game.hands], [2, 2, 2, 1])

    def test_single_player_auto_wins(self):
        topic = make_topic("t", ["東京"])
        hands = [["東京", "青森"], ["大阪", "滋賀"], ["福岡", "佐賀"], ["長野", "富山"]]
        used = {c for h in hands for c in h}
        deck = [c for c in ALL_CARDS if c not in used]
        game = build_game(hands, deck, [], topic)
        Scripted.plans = {
            0: [Action(kind=PLAY, card="東京")],
            1: [Action(kind=PASS)],
            2: [Action(kind=PASS)],
            3: [Action(kind=PASS)],
        }
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]

        game.play_round()
        self.assertEqual([len(h) for h in game.hands], [1, 2, 2, 2])
        self.assertEqual(game.record.solo_wins, 1)

    def test_all_pass_changes_nothing(self):
        topic = make_topic("t", ["東京"])
        hands = [["東京", "青森"], ["大阪", "滋賀"], ["福岡", "佐賀"], ["長野", "富山"]]
        used = {c for h in hands for c in h}
        deck = [c for c in ALL_CARDS if c not in used]
        game = build_game(hands, deck, [], topic)
        Scripted.plans = {s: [Action(kind=PASS)] for s in range(4)}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]

        game.play_round()
        self.assertEqual([len(h) for h in game.hands], [2, 2, 2, 2])
        self.assertEqual(game.record.all_pass_rounds, 1)
        self.assertEqual(game.discard, [])

    def test_winner_with_last_card_ends_the_game(self):
        topic = make_topic("t", ["東京", "大阪"])
        hands = [["東京"], ["大阪", "滋賀"], ["福岡", "佐賀"], ["長野", "富山"]]
        used = {c for h in hands for c in h}
        deck = [c for c in ALL_CARDS if c not in used]
        game = build_game(hands, deck, [], topic)
        Scripted.plans = {
            0: [Action(kind=PLAY, card="東京")],
            1: [Action(kind=PLAY, card="大阪")],
            2: [Action(kind=PASS)],
            3: [Action(kind=PASS)],
        }
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]

        self.assertTrue(game.play_round())
        self.assertEqual(game.record.winner, 0)
        self.assertEqual(game.record.win_type, "rank")
        self.assertEqual(game.hands[0], [])


# --- パス -----------------------------------------------------------------

class TestPass(ScriptedTestCase):
    def test_consecutive_pass_is_rejected(self):
        topic = make_topic("t", ["東京"])
        hands = [["東京", "青森"], ["大阪", "滋賀"], ["福岡", "佐賀"], ["長野", "富山"]]
        used = {c for h in hands for c in h}
        deck = [c for c in ALL_CARDS if c not in used]
        game = build_game(hands, deck, [], topic)
        Scripted.plans = {s: [Action(kind=PASS), Action(kind=PASS)] for s in range(4)}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]

        game.play_round()
        self.assertTrue(all(game.passed_last))
        with self.assertRaises(InvariantViolation):
            game.play_round()

    def test_consecutive_pass_allowed_in_variant(self):
        cfg = replace(BASE_RULES, allow_consecutive_pass=True)
        topic = make_topic("t", ["東京"])
        hands = [["東京", "青森"], ["大阪", "滋賀"], ["福岡", "佐賀"], ["長野", "富山"]]
        used = {c for h in hands for c in h}
        deck = [c for c in ALL_CARDS if c not in used]
        game = build_game(hands, deck, [], topic, cfg=cfg)
        Scripted.plans = {s: [Action(kind=PASS), Action(kind=PASS)] for s in range(4)}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]

        game.play_round()
        game.play_round()
        self.assertEqual([len(h) for h in game.hands], [2, 2, 2, 2])


# --- メルド ---------------------------------------------------------------

class TestMeld(ScriptedTestCase):
    def _four_player_state(self, p0_hand):
        hands = [list(p0_hand), ["大阪", "滋賀"], ["福岡", "佐賀"], ["長野", "富山"]]
        used = {c for h in hands for c in h}
        deck = [c for c in ALL_CARDS if c not in used]
        return hands, deck

    def test_three_meld_keeps_hand_size(self):
        topic = make_topic("t", ["東京"])
        hands, deck = self._four_player_state(["東京", "千葉", "埼玉", "大分", "北海道"])
        deck = [c for c in deck if c != "沖縄"]
        game = build_game(hands, deck, ["沖縄"], topic)
        Scripted.plans = {
            0: [Action(kind=MELD, block="A", size=3)],
            1: [Action(kind=PASS)], 2: [Action(kind=PASS)], 3: [Action(kind=PASS)],
        }
        Scripted.picks = {0: lambda v, b, n, d: ["沖縄"]}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]

        game.play_round()
        self.assertEqual(len(game.hands[0]), 5)          # ±0
        self.assertIn("沖縄", game.hands[0])
        self.assertEqual(game.record.meld3, 1)
        # 使ったカードは精算後に捨て札へ
        for card in ("東京", "千葉", "埼玉"):
            self.assertIn(card, game.discard)

    def test_meld_cannot_reselect_its_own_cards(self):
        """④使ったカードは②の後に捨て札へ = 自分が今出した分は選べない。"""
        topic = make_topic("t", ["東京"])
        hands, deck = self._four_player_state(["東京", "千葉", "埼玉", "大分", "北海道"])
        game = build_game(hands, deck, [], topic)
        seen = {}
        Scripted.plans = {
            0: [Action(kind=MELD, block="A", size=3)],
            1: [Action(kind=PASS)], 2: [Action(kind=PASS)], 3: [Action(kind=PASS)],
        }

        def capture(view, block, need, discard):
            seen["discard"] = list(discard)
            return []

        Scripted.picks = {0: capture}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        game.play_round()
        self.assertEqual(seen["discard"], [])            # 自分の3枚は見えていない

    def test_block_limit_is_enforced(self):
        topic = make_topic("t", ["東京"])
        hands, deck = self._four_player_state(["東京", "千葉", "埼玉", "大分", "北海道"])
        discard = ["群馬", "栃木"]                        # どちらもブロックA
        deck = [c for c in deck if c not in discard]
        game = build_game(hands, deck, discard, topic)
        Scripted.plans = {
            0: [Action(kind=MELD, block="A", size=3)],
            1: [Action(kind=PASS)], 2: [Action(kind=PASS)], 3: [Action(kind=PASS)],
        }
        Scripted.picks = {0: lambda v, b, n, d: ["群馬", "栃木"]}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        with self.assertRaises(InvariantViolation):
            game.play_round()

    def test_both_lone_cards_can_be_taken(self):
        topic = make_topic("t", ["東京"])
        hands, deck = self._four_player_state(["東京", "千葉", "埼玉", "大分", "宮崎"])
        discard = ["北海道", "沖縄"]
        deck = [c for c in deck if c not in discard]
        game = build_game(hands, deck, discard, topic)
        Scripted.plans = {
            0: [Action(kind=MELD, block="A", size=3)],
            1: [Action(kind=PASS)], 2: [Action(kind=PASS)], 3: [Action(kind=PASS)],
        }
        Scripted.picks = {0: lambda v, b, n, d: ["北海道", "沖縄"]}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        game.play_round()
        self.assertEqual(len(game.hands[0]), 5)
        self.assertIn("北海道", game.hands[0])
        self.assertIn("沖縄", game.hands[0])

    def test_four_meld_toggles_revolution(self):
        topic = make_topic("t", ["東京"])
        hands, deck = self._four_player_state(["東京", "千葉", "埼玉", "群馬", "大分"])
        game = build_game(hands, deck, [], topic)
        Scripted.plans = {
            0: [Action(kind=MELD, block="A", size=4)],
            1: [Action(kind=PASS)], 2: [Action(kind=PASS)], 3: [Action(kind=PASS)],
        }
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        game.play_round()
        self.assertTrue(game.revolution)
        self.assertEqual(game.record.revolution_toggles, 1)
        self.assertEqual(len(game.hands[0]), 5)

    def test_five_meld_wins_immediately(self):
        topic = make_topic("t", ["東京"])
        hands, deck = self._four_player_state(["東京", "千葉", "埼玉", "群馬", "栃木"])
        game = build_game(hands, deck, [], topic)
        Scripted.plans = {
            0: [Action(kind=MELD, block="A", size=5)],
            1: [Action(kind=PLAY, card="大阪")],
            2: [Action(kind=PASS)], 3: [Action(kind=PASS)],
        }
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        self.assertTrue(game.play_round())
        self.assertEqual(game.record.winner, 0)
        self.assertEqual(game.record.win_type, "five_meld")
        self.assertEqual(game.hands[0], [])
        self.assertEqual(len(game.hands[1]), 2)          # 順位勝負は処理されない

    def test_five_meld_takes_priority_over_four_meld(self):
        topic = make_topic("t", ["東京"])
        hands = [
            ["大阪", "滋賀", "京都", "奈良"],
            ["東京", "千葉", "埼玉", "群馬", "栃木"],
            ["福岡", "佐賀"], ["長野", "富山"],
        ]
        used = {c for h in hands for c in h}
        deck = [c for c in ALL_CARDS if c not in used]
        game = build_game(hands, deck, [], topic)
        Scripted.plans = {
            0: [Action(kind=MELD, block="C", size=4)],
            1: [Action(kind=MELD, block="A", size=5)],
            2: [Action(kind=PASS)], 3: [Action(kind=PASS)],
        }
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        self.assertTrue(game.play_round())
        self.assertEqual(game.record.winner, 1)
        self.assertFalse(game.revolution)                # 革命は処理されない
        self.assertEqual(len(game.hands[0]), 4)          # 4枚役も処理されない

    def test_earliest_seat_wins_simultaneous_five_melds(self):
        topic = make_topic("t", ["東京"])
        hands = [
            ["東京", "千葉", "埼玉", "群馬", "栃木"],
            ["大阪", "滋賀", "京都", "奈良", "兵庫"],
            ["福岡", "佐賀"], ["長野", "富山"],
        ]
        used = {c for h in hands for c in h}
        deck = [c for c in ALL_CARDS if c not in used]
        game = build_game(hands, deck, [], topic)
        Scripted.plans = {
            0: [Action(kind=MELD, block="A", size=5)],
            1: [Action(kind=MELD, block="C", size=5)],
            2: [Action(kind=PASS)], 3: [Action(kind=PASS)],
        }
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        game.play_round()
        self.assertEqual(game.record.winner, 0)

    def test_illegal_meld_is_rejected(self):
        topic = make_topic("t", ["東京"])
        hands, deck = self._four_player_state(["東京", "千葉", "兵庫", "大分", "北海道"])
        game = build_game(hands, deck, [], topic)
        Scripted.plans = {
            0: [Action(kind=MELD, block="A", size=3)],   # Aは2枚しかない
            1: [Action(kind=PASS)], 2: [Action(kind=PASS)], 3: [Action(kind=PASS)],
        }
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]
        with self.assertRaises(InvariantViolation):
            game.play_round()


# --- 山札 -----------------------------------------------------------------

class TestDeck(ScriptedTestCase):
    def test_reshuffle_when_deck_is_low(self):
        topic = make_topic("t", ["東京"])
        hands = [["東京", "青森"], ["大阪", "滋賀"], ["福岡", "佐賀"], ["長野", "富山"]]
        used = {c for h in hands for c in h}
        rest = [c for c in ALL_CARDS if c not in used]
        deck, discard = rest[:4], rest[4:]
        game = build_game(hands, deck, discard, topic)
        Scripted.plans = {s: [Action(kind=PASS)] for s in range(4)}
        game.strategies = [Scripted(s, random.Random(s)) for s in range(4)]

        game.play_round()
        self.assertEqual(len(game.deck), 39)
        self.assertEqual(game.discard, [])
        self.assertEqual(game.record.deck_reshuffles, 1)

    def test_deck_and_discard_are_never_both_empty(self):
        """山+捨は常に27枚以上ある(手札は最大20枚)ので補充不能は起こり得ない。"""
        for seed in range(30):
            for ai in ("random", "heuristic"):
                record = play_game(seed, make_factory(ai), BASE_RULES)
                self.assertIsNone(record.violation)


# --- 通し実行での不変条件 --------------------------------------------------

class TestInvariantsOverManyGames(unittest.TestCase):
    def test_random_ai_200_games(self):
        self._run("random", 200)

    def test_heuristic_ai_200_games(self):
        self._run("heuristic", 200)

    def _run(self, ai, n):
        factory = make_factory(ai)
        for seed in range(n):
            record = play_game(seed, factory, BASE_RULES)
            self.assertIsNone(record.violation, f"seed={seed}: {record.violation}")
            self.assertTrue(record.finished, f"seed={seed} が決着しなかった")
            self.assertIsNotNone(record.winner)
            self.assertEqual(record.final_hands[record.winner], 0)
            for count in record.final_hands:
                self.assertGreaterEqual(count, 0)
                self.assertLessEqual(count, 5)

    def test_hand_never_exceeds_limit_during_play(self):
        """全ラウンドの手札推移を追って 0〜5 を確認する。"""
        factory = make_factory("heuristic")
        for seed in range(20):
            record = play_game(seed, factory, BASE_RULES, verbose=True)
            for log in record.rounds_log:
                for counts in (log["hands_before"], log["hands_after"]):
                    for count in counts:
                        self.assertTrue(0 <= count <= 5, f"seed={seed} {log}")

    def test_total_cards_stay_47(self):
        """終局時点の 山+捨+手札 が47枚であることは engine が毎ラウンド検証済み。"""
        record = play_game(12345, make_factory("random"), BASE_RULES)
        self.assertIsNone(record.violation)
        self.assertEqual(sum(record.final_hands) <= 20, True)
        self.assertEqual(NUM_CARDS, 47)


if __name__ == "__main__":
    unittest.main()
