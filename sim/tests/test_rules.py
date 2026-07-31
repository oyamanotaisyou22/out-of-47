"""カード構成・順位判定・メルド成立条件の単体テスト。"""

import random
import sys
import unittest
from dataclasses import replace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from cards import (  # noqa: E402
    ALL_CARDS,
    BLOCK_CARDS,
    BLOCK_OF,
    LONE_BLOCK,
    NUM_CARDS,
    TopicDeck,
    block_counts,
    deal,
    generate_topics,
)
from game import legal_melds  # noqa: E402
from rules import (  # noqa: E402
    BASE_RULES,
    InvariantViolation,
    beats,
    pick_limit_for,
    quality,
    validate_picks,
)


class TestCards(unittest.TestCase):
    def test_composition(self):
        self.assertEqual(NUM_CARDS, 47)
        self.assertEqual(len(BLOCK_CARDS["A"]), 13)
        self.assertEqual(len(BLOCK_CARDS["B"]), 9)
        self.assertEqual(len(BLOCK_CARDS["C"]), 12)
        self.assertEqual(len(BLOCK_CARDS["D"]), 11)
        self.assertEqual(len(BLOCK_CARDS[LONE_BLOCK]), 2)
        self.assertEqual(13 + 9 + 12 + 11 + 2, 47)

    def test_lone_cards_are_distinguishable(self):
        self.assertEqual(set(BLOCK_CARDS[LONE_BLOCK]), {"北海道", "沖縄"})
        self.assertNotEqual("北海道", "沖縄")
        self.assertEqual(BLOCK_OF["北海道"], LONE_BLOCK)
        self.assertEqual(BLOCK_OF["沖縄"], LONE_BLOCK)

    def test_deal(self):
        rng = random.Random(1)
        hands, deck = deal(rng, 4, 5)
        self.assertEqual([len(h) for h in hands], [5, 5, 5, 5])
        self.assertEqual(len(deck), 27)
        seen = [c for h in hands for c in h] + deck
        self.assertEqual(len(set(seen)), 47)

    def test_block_counts(self):
        counts = block_counts(["東京", "千葉", "大阪", "北海道"])
        self.assertEqual(counts, {"A": 2, "C": 1, LONE_BLOCK: 1})


class TestTopics(unittest.TestCase):
    def test_ranks_are_unique_permutation(self):
        topics = generate_topics(random.Random(7), count=20)
        self.assertEqual(len(topics), 20)
        for topic in topics:
            self.assertEqual(sorted(topic.ranks.values()), list(range(1, 48)))
            self.assertEqual(set(topic.ranks), set(ALL_CARDS))

    def test_topic_deck_reshuffles_when_exhausted(self):
        rng = random.Random(3)
        deck = TopicDeck(generate_topics(rng, count=5), rng)
        drawn = [deck.draw() for _ in range(12)]
        self.assertEqual(len(drawn), 12)
        self.assertGreaterEqual(deck.reshuffles, 2)


class TestRanking(unittest.TestCase):
    def test_normal_smaller_rank_wins(self):
        self.assertTrue(beats(3, 20, revolution=False))
        self.assertFalse(beats(20, 3, revolution=False))

    def test_revolution_larger_rank_wins(self):
        self.assertTrue(beats(40, 5, revolution=True))
        self.assertFalse(beats(5, 40, revolution=True))

    def test_quality_endpoints(self):
        self.assertAlmostEqual(quality(1, False), 1.0)
        self.assertAlmostEqual(quality(47, False), 0.0)
        self.assertAlmostEqual(quality(1, True), 0.0)
        self.assertAlmostEqual(quality(47, True), 1.0)


class TestMeldDetection(unittest.TestCase):
    def test_three_of_a_block(self):
        hand = ["東京", "千葉", "埼玉", "大阪", "北海道"]
        self.assertEqual(legal_melds(hand, BASE_RULES), {"A": [3]})

    def test_four_of_a_block(self):
        hand = ["東京", "千葉", "埼玉", "群馬", "大阪"]
        self.assertEqual(legal_melds(hand, BASE_RULES), {"A": [3, 4]})

    def test_five_requires_full_hand_of_one_block(self):
        hand = ["東京", "千葉", "埼玉", "群馬", "栃木"]
        self.assertEqual(legal_melds(hand, BASE_RULES), {"A": [3, 4, 5]})

    def test_four_card_hand_cannot_declare_five(self):
        hand = ["東京", "千葉", "埼玉", "群馬"]
        self.assertEqual(legal_melds(hand, BASE_RULES), {"A": [3, 4]})

    def test_lone_cards_never_form_a_meld(self):
        hand = ["北海道", "沖縄", "東京", "大阪", "福岡"]
        self.assertEqual(legal_melds(hand, BASE_RULES), {})

    def test_two_blocks_at_once(self):
        hand = ["東京", "千葉", "埼玉", "大阪", "京都"]
        self.assertEqual(legal_melds(hand, BASE_RULES), {"A": [3]})


class TestPickLimit(unittest.TestCase):
    def test_default_limit_is_one_per_block(self):
        self.assertEqual(pick_limit_for("A", BASE_RULES), 1)
        self.assertEqual(pick_limit_for("D", BASE_RULES), 1)

    def test_lone_is_exempt(self):
        self.assertGreater(pick_limit_for(LONE_BLOCK, BASE_RULES), 1)

    def test_validate_rejects_two_of_same_block(self):
        with self.assertRaises(InvariantViolation):
            validate_picks(["東京", "千葉"], BASE_RULES)

    def test_validate_allows_one_each(self):
        validate_picks(["東京", "大阪", "福岡", "北海道"], BASE_RULES)

    def test_validate_allows_both_lone_cards(self):
        validate_picks(["北海道", "沖縄"], BASE_RULES)

    def test_no_limit_variant(self):
        cfg = replace(BASE_RULES, meld_block_limit=0)
        validate_picks(["東京", "千葉", "埼玉"], cfg)

    def test_no_pick_variant(self):
        cfg = replace(BASE_RULES, meld_block_limit=-1)
        self.assertEqual(pick_limit_for("A", cfg), 0)
        with self.assertRaises(InvariantViolation):
            validate_picks(["東京"], cfg)


if __name__ == "__main__":
    unittest.main()
