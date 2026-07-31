"""v5 ゲームエンジン。

ラウンドの流れ:
  1. お題を1枚めくる(選択者はいない。先の preview 枚は全員に見えている)
  2. 全員が同時に「カードを1枚出す」か「同ブロックのメルドを宣言」
  3. 判定
     a. メルド:宣言枚数を手札から捨てる(-N)。そのラウンドの勝負には参加しない
     b. 一匹狼が出されていれば、そのラウンドの判定を反転する。出した本人は勝負に参加せず捨てるだけ(-1)
     c. 順位勝負:出したカードは全員捨てる(-1)
        1位  … さらに手札から1枚選び、相手1人に渡す(自分 -1 / 相手 +1)
        最下位… さらに山から1枚引く(+1)
  4. 手札0枚になったプレイヤーがいれば終了
"""

from __future__ import annotations

import random
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from cards import BLOCK_OF, LONE_BLOCK, NUM_CARDS, Topic, block_counts  # noqa: E402
from rules_v5 import BASE_V5, MELDABLE, InvariantV5, RuleV5, beats, generate_topics  # noqa: E402

PLAY = "play"
MELD = "meld"


@dataclass(frozen=True)
class ActionV5:
    kind: str
    card: Optional[str] = None
    block: Optional[str] = None
    size: int = 0


@dataclass
class ViewV5:
    """AIに渡す視界。

    v4との違い:相手の手札は「ブロック色の構成」まで見える(どの県かは見えない)。
    これが押し付け先の選定・メルドの気配の察知・お題との相性の読みを可能にする。
    """

    seat: int
    hand: List[str]
    hand_counts: List[int]
    opponent_blocks: List[Dict[str, int]]   # 座席 -> {ブロック: 枚数}(自分の分も含む)
    topic: Topic
    upcoming: List[Topic]
    discard: List[str]
    deck_count: int
    round_no: int
    rules: RuleV5
    rng: random.Random


@dataclass
class RecordV5:
    seed: int
    strategy: str
    rounds: int = 0
    winner: Optional[int] = None
    win_type: Optional[str] = None       # "battle" / "push" / "meld"
    finished: bool = False
    melds: int = 0
    meld_cards: int = 0
    reversals: int = 0                   # 一匹狼による判定反転が起きたラウンド数
    pushes: int = 0
    pushes_at_leader: int = 0            # 押し付け先が「最少手札のプレイヤー」だった回数
    battles: int = 0
    deck_reshuffles: int = 0
    final_hands: List[int] = field(default_factory=list)
    max_hand: int = 0
    spread_sum: float = 0.0              # 各ラウンド終了時の(最大手札-最小手札)の合計
    lead_changes: int = 0
    rounds_log: List[Dict[str, Any]] = field(default_factory=list)
    violation: Optional[str] = None

    @property
    def mean_spread(self) -> float:
        return self.spread_sum / self.rounds if self.rounds else 0.0

    def to_json(self) -> Dict[str, Any]:
        return {
            "seed": self.seed, "strategy": self.strategy, "rounds": self.rounds,
            "winner": self.winner, "win_type": self.win_type, "finished": self.finished,
            "melds": self.melds, "meld_cards": self.meld_cards, "reversals": self.reversals,
            "pushes": self.pushes, "pushes_at_leader": self.pushes_at_leader,
            "battles": self.battles, "deck_reshuffles": self.deck_reshuffles,
            "final_hands": self.final_hands, "max_hand": self.max_hand,
            "mean_spread": round(self.mean_spread, 3), "lead_changes": self.lead_changes,
            "violation": self.violation,
        }


def legal_melds_v5(hand: Sequence[str], cfg: RuleV5) -> Dict[str, List[int]]:
    """宣言可能なメルドを {ブロック: [枚数,...]} で返す。一匹狼はメルドに使えない。"""
    result: Dict[str, List[int]] = {}
    counts = block_counts(hand)
    for block in MELDABLE:
        count = counts.get(block, 0)
        if count >= cfg.meld_min:
            result[block] = list(range(cfg.meld_min, count + 1))
    return result


class GameV5:
    def __init__(self, seed: int, strategies: Sequence[Any], cfg: RuleV5 = BASE_V5,
                 verbose: bool = False, strategy_name: str = "") -> None:
        self.cfg = cfg
        self.rng = random.Random(seed)
        self.strategies = list(strategies)
        self.verbose = verbose
        self.record = RecordV5(seed=seed, strategy=strategy_name)

        from cards import ALL_CARDS
        deck = list(ALL_CARDS)
        self.rng.shuffle(deck)
        self.hands: List[List[str]] = [
            [deck.pop() for _ in range(cfg.initial_hand)] for _ in range(cfg.players)
        ]
        self.deck: List[str] = deck
        self.discard: List[str] = []

        self.topics = generate_topics(self.rng, 200, cfg)
        self.topic_index = 0
        self.upcoming: List[Topic] = [self._next_topic() for _ in range(cfg.preview + 1)]
        self._prev_leaders: Optional[frozenset] = None
        self._check("配札直後")

    def _next_topic(self) -> Topic:
        if self.topic_index >= len(self.topics):
            self.topic_index = 0
            self.rng.shuffle(self.topics)
        topic = self.topics[self.topic_index]
        self.topic_index += 1
        return topic

    def _check(self, where: str, aside: int = 0) -> None:
        total = len(self.deck) + len(self.discard) + sum(len(h) for h in self.hands) + aside
        if total != NUM_CARDS:
            raise InvariantV5(
                f"総枚数違反[{where}]: {total}枚 (山{len(self.deck)} 捨{len(self.discard)} "
                f"手{[len(h) for h in self.hands]} 保留{aside})"
            )
        for seat, hand in enumerate(self.hands):
            if len(hand) < 0:
                raise InvariantV5(f"手札が負[{where}]: P{seat + 1}")
        if aside == 0:
            seen = list(self.deck) + list(self.discard) + [c for h in self.hands for c in h]
            if len(set(seen)) != NUM_CARDS:
                raise InvariantV5(f"カードの重複または欠落[{where}]")

    def _draw(self) -> Optional[str]:
        if not self.deck:
            if not self.discard:
                return None
            self.deck = list(self.discard)
            self.discard = []
            self.rng.shuffle(self.deck)
            self.record.deck_reshuffles += 1
        return self.deck.pop()

    def _view(self, seat: int) -> ViewV5:
        return ViewV5(
            seat=seat,
            hand=list(self.hands[seat]),
            hand_counts=[len(h) for h in self.hands],
            opponent_blocks=[dict(block_counts(h)) for h in self.hands],
            topic=self.upcoming[0],
            upcoming=list(self.upcoming[1:]),
            discard=list(self.discard),
            deck_count=len(self.deck),
            round_no=self.record.rounds + 1,
            rules=self.cfg,
            rng=self.rng,
        )

    def play_round(self) -> bool:
        cfg = self.cfg
        self.record.rounds += 1
        round_no = self.record.rounds
        topic = self.upcoming[0]

        # 1. 全員が同時に行動を決める
        actions: List[ActionV5] = []
        for seat in range(cfg.players):
            action = self.strategies[seat].choose_action(self._view(seat))
            self._validate(seat, action)
            actions.append(action)

        log: Dict[str, Any] = {
            "round": round_no, "topic": topic.topic_id,
            "hands_before": [len(h) for h in self.hands],
            "actions": [{"seat": s + 1, "kind": a.kind, "card": a.card,
                         "block": a.block, "size": a.size} for s, a in enumerate(actions)],
        }

        # 2a. メルド(座席順)
        for seat in range(cfg.players):
            action = actions[seat]
            if action.kind != MELD:
                continue
            used = [c for c in self.hands[seat] if BLOCK_OF[c] == action.block][:action.size]
            for card in used:
                self.hands[seat].remove(card)
            self.discard.extend(used)
            for _ in range(cfg.meld_refill):
                drawn = self._draw()
                if drawn:
                    self.hands[seat].append(drawn)
            self.record.melds += 1
            self.record.meld_cards += len(used)
            self._check(f"R{round_no} P{seat + 1} メルド後")

        # 2b. 一匹狼による判定反転(出した本人は勝負に参加しない)
        played = [(s, a.card) for s, a in enumerate(actions) if a.kind == PLAY]
        lone_players = [(s, c) for s, c in played if BLOCK_OF[c] == LONE_BLOCK]
        reversed_round = bool(lone_players) and cfg.lone_reversal
        if reversed_round:
            self.record.reversals += 1
        for seat, card in lone_players:
            if cfg.lone_reversal:
                self.hands[seat].remove(card)
                self.discard.append(card)
        contenders = [(s, c) for s, c in played
                      if not (cfg.lone_reversal and BLOCK_OF[c] == LONE_BLOCK)]

        # 2c. 順位勝負
        winner: Optional[int] = None
        loser: Optional[int] = None
        if contenders:
            self.record.battles += 1
            winner, best = contenders[0][0], topic.rank(contenders[0][1])
            loser, worst = contenders[0][0], topic.rank(contenders[0][1])
            for seat, card in contenders[1:]:
                rank = topic.rank(card)
                if beats(rank, best, reversed_round):
                    winner, best = seat, rank
                if beats(worst, rank, reversed_round):
                    loser, worst = seat, rank
            for seat, card in contenders:
                self.hands[seat].remove(card)

            # 1位以外は出した1枚を山から補充する(自分が今出したカードは引き戻せない)
            if cfg.losers_redraw:
                for seat, _card in contenders:
                    if seat != winner:
                        drawn = self._draw()
                        if drawn:
                            self.hands[seat].append(drawn)
            for _seat, card in contenders:
                self.discard.append(card)

            # 最下位への追加ペナルティ(参加者が2人以上のときだけ)
            if cfg.last_place_penalty and len(contenders) >= 2 and loser is not None:
                for _ in range(cfg.last_place_penalty):
                    drawn = self._draw()
                    if drawn:
                        self.hands[loser].append(drawn)

            # 1位は手札から1枚選んで相手に押し付ける
            if cfg.winner_push and winner is not None and self.hands[winner]:
                # 押し付け先が「1位以外で最も手札が少ない相手」だったかを、渡す前に判定する
                before = [len(h) for h in self.hands]
                lowest = min(c for s, c in enumerate(before) if s != winner)
                target, card = self.strategies[winner].choose_push(self._view(winner))
                if target == winner or card not in self.hands[winner]:
                    raise InvariantV5(f"不正な押し付け: P{winner + 1} -> P{target + 1} {card}")
                self.hands[winner].remove(card)
                self.hands[target].append(card)
                self.record.pushes += 1
                if before[target] == lowest:
                    self.record.pushes_at_leader += 1
                log["push"] = {"from": winner + 1, "to": target + 1, "card": card}

        self._check(f"R{round_no} 判定後")

        # 3. 統計
        counts = [len(h) for h in self.hands]
        self.record.max_hand = max(self.record.max_hand, max(counts))
        self.record.spread_sum += max(counts) - min(counts)
        low = min(counts)
        leaders = frozenset(s for s, c in enumerate(counts) if c == low)
        if self._prev_leaders is not None and leaders != self._prev_leaders:
            self.record.lead_changes += 1
        self._prev_leaders = leaders

        log["reversed"] = reversed_round
        log["winner"] = None if winner is None else winner + 1
        log["hands_after"] = counts
        if self.verbose:
            self.record.rounds_log.append(log)

        # 4. 終了判定(手札0枚。複数いれば座席順)
        out = [s for s in range(cfg.players) if not self.hands[s]]
        if out:
            self.record.winner = out[0]
            self.record.win_type = (
                "meld" if actions[out[0]].kind == MELD
                else "push" if winner == out[0] and log.get("push") else "battle"
            )
            self.record.finished = True
            self.record.final_hands = counts
            return True

        # 5. 次のお題へ
        self.upcoming.pop(0)
        self.upcoming.append(self._next_topic())
        return False

    def _validate(self, seat: int, action: ActionV5) -> None:
        hand = self.hands[seat]
        if action.kind == PLAY:
            if action.card not in hand:
                raise InvariantV5(f"手札にないカードを出した: P{seat + 1} {action.card}")
            return
        if action.kind == MELD:
            available = legal_melds_v5(hand, self.cfg)
            if action.block not in available or action.size not in available[action.block]:
                raise InvariantV5(
                    f"不正なメルド: P{seat + 1} {action.block}x{action.size} hand={hand}"
                )
            return
        raise InvariantV5(f"未知の行動: {action.kind}")


def play_game_v5(seed: int, factory, cfg: RuleV5 = BASE_V5, verbose: bool = False,
                 strategy_name: str = "") -> RecordV5:
    rng = random.Random(seed ^ 0x5DEECE6)
    strategies = [factory(seat, rng) for seat in range(cfg.players)]
    game = GameV5(seed, strategies, cfg, verbose=verbose, strategy_name=strategy_name)
    try:
        while game.record.rounds < cfg.max_rounds:
            if game.play_round():
                break
        else:
            game.record.finished = False
            game.record.final_hands = [len(h) for h in game.hands]
            game.record.violation = (
                f"未決着({cfg.max_rounds}ラウンド打ち切り) 手札={[list(h) for h in game.hands]}"
            )
    except InvariantV5 as exc:
        game.record.violation = f"{exc} | R{game.record.rounds}"
        game.record.finished = False
        game.record.final_hands = [len(h) for h in game.hands]
    return game.record
