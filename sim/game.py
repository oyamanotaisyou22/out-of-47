"""ゲームエンジン(1試合の進行)。

ラウンドの処理順序はルールブック6節・指示書1-5節に従う:
  1. 山札チェック → 2. お題選択 → 3. 全員同時に行動決定
  → 4. 判定(5枚役 → 3/4枚メルド → 順位勝負 → パス)
  → 5. お題入替 → 6. 選択者交代 → 7. 終了判定
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence

from cards import (
    ALL_CARDS,
    BLOCK_OF,
    LONE_BLOCK,
    MELDABLE_BLOCKS,
    NUM_CARDS,
    Topic,
    TopicDeck,
    block_counts,
    deal,
    generate_topics,
)
from rules import BASE_RULES, InvariantViolation, RuleConfig, beats, validate_picks

PLAY = "play"
MELD = "meld"
PASS = "pass"


@dataclass(frozen=True)
class Action:
    """1ラウンドの行動。"""

    kind: str                      # PLAY / MELD / PASS
    card: Optional[str] = None     # PLAY のとき出すカード
    block: Optional[str] = None    # MELD のときのブロック
    size: int = 0                  # MELD のとき 3/4/5


@dataclass
class PlayerView:
    """AIに渡す視界。相手の手札・山札の中身は含めない(公開情報+自分の手札のみ)。"""

    seat: int
    hand: List[str]
    hand_counts: List[int]
    revolution: bool
    active_topic: Topic
    topic_pool: List[Topic]
    discard: List[str]
    deck_count: int
    can_pass: bool
    can_play: bool
    round_no: int
    rules: RuleConfig
    rng: random.Random


@dataclass
class MeldEvent:
    """メルド1回分の記録(ブロック偏り集めの検証用)。"""

    round_no: int
    seat: int
    block: str
    size: int
    picked_blocks: List[str] = field(default_factory=list)   # 捨て札から取ったカードのブロック
    from_deck: int = 0


@dataclass
class GameRecord:
    """1試合の記録。"""

    seed: int
    strategy: str
    rounds: int = 0
    winner: Optional[int] = None
    win_type: Optional[str] = None            # "rank" / "five_meld" / None(未決着)
    finished: bool = False
    meld3: int = 0
    meld4: int = 0
    meld5: int = 0
    revolution_toggles: int = 0
    revolution_at_end: bool = False
    passes: int = 0
    battles: int = 0                          # 順位勝負が成立したラウンド数
    # お題選択者が「自分で選んだお題の勝負」に参加したときの成績(仮説4)
    chooser_battles: int = 0
    chooser_wins: int = 0
    chooser_expected_wins: float = 0.0        # 参加人数から求まる無作為なら期待される勝ち数
    solo_wins: int = 0                        # 1人だけがカードを出して自動勝利した回数
    all_pass_rounds: int = 0
    deck_reshuffles: int = 0                  # ラウンド開始時の山札リセット
    emergency_reshuffles: int = 0             # 補充中に山札が尽きて行った緊急リセット
    picks_from_discard: int = 0               # 精算で捨て札から取った総枚数
    picks_offered: int = 0                    # 精算で取れたはずの総枚数(=3/4枚役の使用枚数)
    final_hands: List[int] = field(default_factory=list)
    melds: List[MeldEvent] = field(default_factory=list)
    max_block_in_hand: int = 0                # 試合中に誰かの手札に同ブロックが何枚まで溜まったか
    # 5枚役は手札5枚が必須。手札は勝利以外で減らないので「5枚を保つ人がいる」期間が
    # そのまま5枚役の可能な窓になる。その窓の最終ラウンドを記録する。
    last_round_with_full_hand: int = 0
    rounds_all_below_full: int = 0            # 誰も5枚を持たなくなってからのラウンド数
    rounds_log: List[Dict[str, Any]] = field(default_factory=list)   # verbose 時のみ
    violation: Optional[str] = None

    def to_json(self) -> Dict[str, Any]:
        data = {
            "seed": self.seed,
            "strategy": self.strategy,
            "rounds": self.rounds,
            "winner": self.winner,
            "win_type": self.win_type,
            "finished": self.finished,
            "meld3": self.meld3,
            "meld4": self.meld4,
            "meld5": self.meld5,
            "revolution_toggles": self.revolution_toggles,
            "revolution_at_end": self.revolution_at_end,
            "passes": self.passes,
            "battles": self.battles,
            "chooser_battles": self.chooser_battles,
            "chooser_wins": self.chooser_wins,
            "chooser_expected_wins": round(self.chooser_expected_wins, 3),
            "solo_wins": self.solo_wins,
            "all_pass_rounds": self.all_pass_rounds,
            "deck_reshuffles": self.deck_reshuffles,
            "emergency_reshuffles": self.emergency_reshuffles,
            "picks_from_discard": self.picks_from_discard,
            "picks_offered": self.picks_offered,
            "final_hands": self.final_hands,
            "max_block_in_hand": self.max_block_in_hand,
            "last_round_with_full_hand": self.last_round_with_full_hand,
            "rounds_all_below_full": self.rounds_all_below_full,
            "melds": [
                {
                    "round": m.round_no,
                    "seat": m.seat,
                    "block": m.block,
                    "size": m.size,
                    "picked_blocks": m.picked_blocks,
                    "from_deck": m.from_deck,
                }
                for m in self.melds
            ],
            "violation": self.violation,
        }
        if self.rounds_log:
            data["rounds_log"] = self.rounds_log
        return data


def legal_melds(hand: Sequence[str], cfg: RuleConfig) -> Dict[str, List[int]]:
    """宣言可能なメルドを {ブロック: [枚数,...]} で返す。

    5枚役は「手札5枚すべてが同じブロック」のときのみ成立する(手札上限が5のため)。
    """
    result: Dict[str, List[int]] = {}
    counts = block_counts(hand)
    for block in MELDABLE_BLOCKS:
        count = counts.get(block, 0)
        if count < 3:
            continue
        sizes = [size for size in (3, 4, 5) if size <= count and size <= len(hand)]
        if 5 in sizes and not (len(hand) == 5 and count == 5):
            sizes.remove(5)
        if sizes:
            result[block] = sizes
    return result


class Game:
    """1試合分の状態と進行。"""

    def __init__(
        self,
        seed: int,
        strategies: Sequence[Any],
        cfg: RuleConfig = BASE_RULES,
        verbose: bool = False,
        strategy_name: str = "",
    ) -> None:
        self.cfg = cfg
        self.rng = random.Random(seed)
        self.strategies = list(strategies)
        self.verbose = verbose
        self.record = GameRecord(seed=seed, strategy=strategy_name)

        hands, deck = deal(self.rng, cfg.players, cfg.initial_hand)
        self.hands: List[List[str]] = hands
        self.deck: List[str] = deck
        self.discard: List[str] = []
        self.passed_last: List[bool] = [False] * cfg.players
        self.revolution = False
        self.chooser = 0

        self.topic_deck = TopicDeck(generate_topics(self.rng, cfg.topic_count), self.rng)
        self.pool: List[Topic] = [self.topic_deck.draw() for _ in range(cfg.pool_size)]

        self._check_invariants("配札直後")

    # --- 不変条件 --------------------------------------------------------

    def _check_invariants(self, where: str, held_aside: int = 0) -> None:
        total = len(self.deck) + len(self.discard) + sum(len(h) for h in self.hands) + held_aside
        if total != NUM_CARDS:
            raise InvariantViolation(
                f"総枚数違反[{where}]: {total}枚 "
                f"(山{len(self.deck)} 捨{len(self.discard)} "
                f"手{[len(h) for h in self.hands]} 保留{held_aside})"
            )
        for seat, hand in enumerate(self.hands):
            if not 0 <= len(hand) <= self.cfg.hand_limit:
                raise InvariantViolation(
                    f"手札枚数違反[{where}]: P{seat + 1} が {len(hand)}枚 "
                    f"(許容 0〜{self.cfg.hand_limit})"
                )
        if held_aside == 0:
            seen = list(self.deck) + list(self.discard) + [c for h in self.hands for c in h]
            if len(set(seen)) != NUM_CARDS:
                raise InvariantViolation(f"カードの重複または欠落[{where}]")

    # --- 山札 ------------------------------------------------------------

    def _draw(self) -> str:
        """山札から1枚引く。尽きていたら捨て札を戻す(ルール外の緊急処理)。"""
        if not self.deck:
            if not self.discard:  # pragma: no cover - 山+捨は常に27枚以上なので到達しない
                raise InvariantViolation("山札・捨て札がともに空")
            self.deck = list(self.discard)
            self.discard = []
            self.rng.shuffle(self.deck)
            self.record.emergency_reshuffles += 1
        return self.deck.pop()

    def _view(
        self, seat: int, active_topic: Optional[Topic], can_pass: bool, can_play: bool = True
    ) -> PlayerView:
        return PlayerView(
            seat=seat,
            hand=list(self.hands[seat]),
            hand_counts=[len(h) for h in self.hands],
            revolution=self.revolution,
            active_topic=active_topic,  # type: ignore[arg-type]
            topic_pool=list(self.pool),
            discard=list(self.discard),
            deck_count=len(self.deck),
            can_pass=can_pass,
            can_play=can_play,
            round_no=self.record.rounds + 1,
            rules=self.cfg,
            rng=self.rng,
        )

    # --- ラウンド --------------------------------------------------------

    def play_round(self) -> bool:
        """1ラウンド進める。ゲームが終了したら True を返す。"""
        cfg = self.cfg
        self.record.rounds += 1
        round_no = self.record.rounds

        # 5枚役の可能性が残っている(=手札5枚の人がいる)ラウンドか
        if any(len(h) >= cfg.hand_limit for h in self.hands):
            self.record.last_round_with_full_hand = round_no
        else:
            self.record.rounds_all_below_full += 1

        # 1. 山札チェック
        if len(self.deck) <= cfg.reshuffle_threshold and self.discard:
            self.deck.extend(self.discard)
            self.discard = []
            self.rng.shuffle(self.deck)
            self.record.deck_reshuffles += 1
        self._check_invariants(f"R{round_no} 山札チェック後")

        # 2. お題選択
        if cfg.topic_selection == "random":
            active_topic = self.rng.choice(self.pool)
        else:
            chooser_view = self._view(self.chooser, None, False)
            active_topic = self.strategies[self.chooser].choose_topic(chooser_view)
            if active_topic not in self.pool:
                raise InvariantViolation(f"プール外のお題が選ばれた: {active_topic}")

        # 3. 全員が同時に行動を決める(この時点の状態のみを見る)
        actions: List[Action] = []
        for seat in range(cfg.players):
            can_play = cfg.chooser_may_play or seat != self.chooser
            # 出せないなら、行動が無くならないようパスは常に許す
            can_pass = cfg.allow_consecutive_pass or not self.passed_last[seat] or not can_play
            action = self.strategies[seat].choose_action(
                self._view(seat, active_topic, can_pass, can_play)
            )
            self._validate_action(seat, action, can_pass, can_play)
            actions.append(action)

        revolution_at_declaration = self.revolution
        log: Dict[str, Any] = {
            "round": round_no,
            "chooser": self.chooser + 1,
            "topic": active_topic.topic_id,
            "revolution_before": self.revolution,
            "hands_before": [len(h) for h in self.hands],
            "deck": len(self.deck),
            "discard": len(self.discard),
            "actions": [
                {"seat": s + 1, "kind": a.kind, "card": a.card, "block": a.block, "size": a.size}
                for s, a in enumerate(actions)
            ],
        }

        # 4-1. 5枚役(即上がり)は他の判定より優先
        five = [s for s, a in enumerate(actions) if a.kind == MELD and a.size == 5]
        if five and cfg.five_meld_instant_win:
            seat = five[0]  # 複数同時なら座席順が早い方
            block = actions[seat].block
            used = [c for c in self.hands[seat] if BLOCK_OF[c] == block]
            self.hands[seat] = []
            self.discard.extend(used)
            self.record.meld5 += 1
            self.record.melds.append(MeldEvent(round_no, seat, block or "?", 5))
            self.record.winner = seat
            self.record.win_type = "five_meld"
            self.record.finished = True
            self._finish(log)
            return True

        # 4-2. 3・4枚メルドを座席順に精算
        for seat in range(cfg.players):
            action = actions[seat]
            if action.kind != MELD:
                continue
            self._settle_meld(seat, action, active_topic, round_no)
            if action.size == 4:
                self.revolution = not self.revolution
                self.record.revolution_toggles += 1

        # 4-3. 順位勝負
        battle_revolution = self.revolution if cfg.revolution_same_round else revolution_at_declaration
        played = [(s, a.card) for s, a in enumerate(actions) if a.kind == PLAY]
        winner: Optional[int] = None
        if played:
            self.record.battles += 1
            if len(played) == 1:
                winner = played[0][0]
                self.record.solo_wins += 1
            else:
                winner = played[0][0]
                best = active_topic.rank(played[0][1])  # type: ignore[arg-type]
                for seat, card in played[1:]:
                    rank = active_topic.rank(card)  # type: ignore[arg-type]
                    if beats(rank, best, battle_revolution):
                        winner, best = seat, rank
            # お題選択者が自分で選んだお題で勝てているか(仮説4)
            if any(seat == self.chooser for seat, _ in played):
                self.record.chooser_battles += 1
                self.record.chooser_expected_wins += 1 / len(played)
                if winner == self.chooser:
                    self.record.chooser_wins += 1

            # 敗者は先に補充する(自分が今出したカードを引き戻さないため)
            for seat, card in played:
                self.hands[seat].remove(card)  # type: ignore[arg-type]
            for seat, _card in played:
                if seat != winner:
                    self.hands[seat].append(self._draw())
            for _seat, card in played:
                self.discard.append(card)  # type: ignore[arg-type]
        else:
            if all(a.kind == PASS for a in actions):
                self.record.all_pass_rounds += 1

        # 4-4. パス:何もしない
        for seat, action in enumerate(actions):
            if action.kind == PASS:
                self.record.passes += 1
            self.passed_last[seat] = action.kind == PASS

        self._check_invariants(f"R{round_no} 精算後")

        # 手札のブロック集中度を記録(仮説3の検証用)
        for hand in self.hands:
            counts = block_counts(hand)
            for block, count in counts.items():
                if block != LONE_BLOCK:
                    self.record.max_block_in_hand = max(self.record.max_block_in_hand, count)

        # 5. お題を入れ替える
        self.pool.remove(active_topic)
        self.pool.append(self.topic_deck.draw())

        # 6. 選択者を次へ
        self.chooser = (self.chooser + 1) % cfg.players

        log["revolution_after"] = self.revolution
        log["winner"] = None if winner is None else winner + 1
        log["hands_after"] = [len(h) for h in self.hands]
        if self.verbose:
            self.record.rounds_log.append(log)

        # 7. 終了判定
        if winner is not None and not self.hands[winner]:
            self.record.winner = winner
            self.record.win_type = "rank"
            self.record.finished = True
            self._finish(log)
            return True
        return False

    def _validate_action(
        self, seat: int, action: Action, can_pass: bool, can_play: bool = True
    ) -> None:
        hand = self.hands[seat]
        if action.kind == PASS:
            if not can_pass:
                raise InvariantViolation(f"連続パス禁止違反: P{seat + 1}")
            return
        if action.kind == PLAY:
            if not can_play:
                raise InvariantViolation(f"出せない場面でカードを出した: P{seat + 1}")
            if action.card not in hand:
                raise InvariantViolation(f"手札にないカードを出した: P{seat + 1} {action.card}")
            return
        if action.kind == MELD:
            available = legal_melds(hand, self.cfg)
            if action.block not in available or action.size not in available[action.block]:
                raise InvariantViolation(
                    f"不正なメルド: P{seat + 1} block={action.block} size={action.size} hand={hand}"
                )
            return
        raise InvariantViolation(f"未知の行動: {action.kind}")

    def _settle_meld(self, seat: int, action: Action, active_topic: Topic, round_no: int) -> None:
        """3・4枚メルドの精算(ルール8節)。

        ①使用カードを手札から抜く(まだ捨て札に入れない)
        ②捨て札から自由選択(同ブロック1枚まで、一匹狼は例外)
        ③足りない分を山から
        ④使用カードを捨て札へ(セルフループ禁止)
        """
        cfg = self.cfg
        size = action.size
        block = action.block or ""
        used = [c for c in self.hands[seat] if BLOCK_OF[c] == block][:size]
        for card in used:
            self.hands[seat].remove(card)
        self._check_invariants(f"R{round_no} P{seat + 1} メルド抜取後", held_aside=len(used))

        view = self._view(seat, active_topic, False)
        picks = list(self.strategies[seat].choose_discard_picks(view, block, size, list(self.discard)))
        if len(picks) > size:
            raise InvariantViolation(f"精算で選びすぎ: P{seat + 1} {len(picks)}/{size}")
        pool = list(self.discard)
        for card in picks:
            if card not in pool:
                raise InvariantViolation(f"捨て札にないカードを選んだ: P{seat + 1} {card}")
            pool.remove(card)
        validate_picks(picks, cfg)

        for card in picks:
            self.discard.remove(card)
            self.hands[seat].append(card)
        from_deck = size - len(picks)
        for _ in range(from_deck):
            self.hands[seat].append(self._draw())
        self.discard.extend(used)

        self.record.picks_from_discard += len(picks)
        self.record.picks_offered += size
        if size == 3:
            self.record.meld3 += 1
        elif size == 4:
            self.record.meld4 += 1
        elif size == 5:  # 5枚役を即上がりにしない変種のときだけ通る
            self.record.meld5 += 1
        self.record.melds.append(
            MeldEvent(
                round_no=round_no,
                seat=seat,
                block=block,
                size=size,
                picked_blocks=[BLOCK_OF[c] for c in picks],
                from_deck=from_deck,
            )
        )
        self._check_invariants(f"R{round_no} P{seat + 1} メルド精算後")

    def _finish(self, log: Dict[str, Any]) -> None:
        self.record.final_hands = [len(h) for h in self.hands]
        self.record.revolution_at_end = self.revolution
        log["hands_after"] = list(self.record.final_hands)
        log["revolution_after"] = self.revolution
        log["winner"] = None if self.record.winner is None else self.record.winner + 1
        if self.verbose:
            self.record.rounds_log.append(log)
        self._check_invariants("終局")


def play_game(
    seed: int,
    strategy_factory,
    cfg: RuleConfig = BASE_RULES,
    verbose: bool = False,
    strategy_name: str = "",
) -> GameRecord:
    """1試合を最後まで進めて記録を返す。

    strategy_factory(seat, rng) -> 戦略オブジェクト
    """
    rng = random.Random(seed ^ 0x5DEECE6)
    strategies = [strategy_factory(seat, rng) for seat in range(cfg.players)]
    game = Game(seed, strategies, cfg, verbose=verbose, strategy_name=strategy_name)
    try:
        while game.record.rounds < cfg.max_rounds:
            if game.play_round():
                break
        else:
            # 打ち切り:再現用に最終状態を残す
            game.record.finished = False
            game.record.final_hands = [len(h) for h in game.hands]
            game.record.revolution_at_end = game.revolution
            game.record.violation = (
                f"未決着({cfg.max_rounds}ラウンド打ち切り) "
                f"手札={[list(h) for h in game.hands]} "
                f"山={len(game.deck)} 捨={len(game.discard)} 革命={game.revolution}"
            )
    except InvariantViolation as exc:
        game.record.violation = (
            f"{exc} | 手札={[list(h) for h in game.hands]} "
            f"山={len(game.deck)} 捨={len(game.discard)} 革命={game.revolution} "
            f"ラウンド={game.record.rounds}"
        )
        game.record.finished = False
        game.record.final_hands = [len(h) for h in game.hands]
    return game.record
