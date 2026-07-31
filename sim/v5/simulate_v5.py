"""v5の検証とパラメータ調整。

    python3 simulate_v5.py --games 1000
    python3 simulate_v5.py --sweep --games 500
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
from collections import Counter
from dataclasses import replace
from pathlib import Path
from typing import Any, Dict, List, Sequence

from game_v5 import RecordV5, play_game_v5
from rules_v5 import BASE_V5, RuleV5
from strategies_v5 import STRATEGIES_V5, make_factory_v5

CHI2_CRIT = 7.815   # df=3, p=.05


def run(n: int, seed: int, ai: str, cfg: RuleV5, verbose_first: int = 0) -> List[RecordV5]:
    factory = make_factory_v5(ai)
    return [
        play_game_v5(seed + i, factory, cfg, verbose=i < verbose_first, strategy_name=ai)
        for i in range(n)
    ]


def summarize(records: Sequence[RecordV5], cfg: RuleV5) -> Dict[str, Any]:
    n = len(records)
    fin = [r for r in records if r.finished]
    rounds = [r.rounds for r in fin]
    seat = [0] * cfg.players
    for r in fin:
        if r.winner is not None:
            seat[r.winner] += 1
    exp = sum(seat) / cfg.players if sum(seat) else 1
    chi2 = sum((c - exp) ** 2 / exp for c in seat) if sum(seat) else 0.0

    def m(v):
        return statistics.fmean(v) if v else 0.0

    pushes = sum(r.pushes for r in records)
    return {
        "games": n,
        "finished": len(fin),
        "violations": [r.violation for r in records if r.violation],
        "rounds_mean": round(m(rounds), 2),
        "rounds_median": statistics.median(rounds) if rounds else 0,
        "rounds_stdev": round(statistics.pstdev(rounds), 2) if len(rounds) > 1 else 0.0,
        "rounds_min": min(rounds) if rounds else 0,
        "rounds_max": max(rounds) if rounds else 0,
        "rounds_hist": dict(sorted(Counter(rounds).items())),
        "seat_wins": seat,
        "seat_chi2": round(chi2, 3),
        "seat_significant": chi2 > CHI2_CRIT,
        "win_type": dict(Counter(r.win_type for r in fin)),
        "melds_per_game": round(m([r.melds for r in records]), 2),
        "meld_cards_per_game": round(m([r.meld_cards for r in records]), 2),
        "games_with_meld": round(sum(1 for r in records if r.melds) / n, 4) if n else 0,
        "reversals_per_game": round(m([r.reversals for r in records]), 2),
        "games_with_reversal": round(sum(1 for r in records if r.reversals) / n, 4) if n else 0,
        "pushes_per_game": round(m([r.pushes for r in records]), 2),
        "push_at_leader_rate": round(
            sum(r.pushes_at_leader for r in records) / pushes, 4) if pushes else 0.0,
        "mean_spread": round(m([r.mean_spread for r in records]), 2),
        "lead_changes": round(m([r.lead_changes for r in records]), 2),
        "max_hand": max((r.max_hand for r in records), default=0),
        "deck_reshuffles": round(m([r.deck_reshuffles for r in records]), 2),
    }


def show(title: str, s: Dict[str, Any]) -> None:
    print(f"\n=== {title} ===")
    print(f"試合数 {s['games']}  決着 {s['finished']}  違反 {len(s['violations'])}")
    print(f"決着ラウンド: 平均 {s['rounds_mean']}  中央 {s['rounds_median']}  "
          f"標準偏差 {s['rounds_stdev']}  範囲 {s['rounds_min']}〜{s['rounds_max']}")
    print(f"座席別勝利 {s['seat_wins']}  χ²={s['seat_chi2']} "
          f"{'★有意差あり' if s['seat_significant'] else '有意差なし'}")
    print(f"勝ち方の内訳: {s['win_type']}")
    print(f"メルド: {s['melds_per_game']}回/試合 ({s['meld_cards_per_game']}枚)  "
          f"発生した試合 {s['games_with_meld']:.1%}")
    print(f"一匹狼による反転: {s['reversals_per_game']}回/試合  "
          f"発生した試合 {s['games_with_reversal']:.1%}")
    print(f"押し付け: {s['pushes_per_game']}回/試合  "
          f"うち最少手札の相手を狙った割合 {s['push_at_leader_rate']:.1%}")
    print(f"手札差(最大-最小)の平均 {s['mean_spread']}枚  "
          f"リード交代 {s['lead_changes']}回/試合  最大手札 {s['max_hand']}枚")
    for v in s["violations"][:3]:
        print(f"  !!! {v}")


def sweep(games: int, seed: int) -> None:
    """パラメータ候補を総当たりして、設計目標に合う組み合わせを探す。"""
    print(f"{'初期':>4}{'meld':>6}{'補充':>5}{'最下位':>7}  "
          f"{'平均R':>6}{'標準偏差':>8}{'χ²':>7}{'メルド率':>9}{'反転率':>8}"
          f"{'手札差':>7}{'最大手':>7}{'違反':>5}")
    print("-" * 92)
    for hand in (5, 6, 7):
        for meld_min in (3, 4):
            for refill in (0, 1):
                for penalty in (0, 1):
                    cfg = replace(BASE_V5, initial_hand=hand, meld_min=meld_min,
                                  meld_refill=refill, last_place_penalty=penalty)
                    s = summarize(run(games, seed, "heuristic", cfg), cfg)
                    print(f"{hand:>4}{meld_min:>6}{refill:>5}{penalty:>7}  "
                          f"{s['rounds_mean']:>6.1f}{s['rounds_stdev']:>8.2f}"
                          f"{s['seat_chi2']:>7.1f}{s['games_with_meld']:>9.1%}"
                          f"{s['games_with_reversal']:>8.1%}{s['mean_spread']:>7.2f}"
                          f"{s['max_hand']:>7}{len(s['violations']):>5}")


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="OUT of 47 v5(再設計版)の検証")
    p.add_argument("--games", type=int, default=1000)
    p.add_argument("--seed", type=int, default=20260727)
    p.add_argument("--ai", default="both", choices=sorted(STRATEGIES_V5) + ["both"])
    p.add_argument("--hand", type=int, default=BASE_V5.initial_hand)
    p.add_argument("--meld-min", type=int, default=BASE_V5.meld_min)
    p.add_argument("--meld-refill", type=int, default=BASE_V5.meld_refill)
    p.add_argument("--no-push", action="store_true", help="押し付けを無効化(対照実験)")
    p.add_argument("--no-lone", action="store_true", help="一匹狼の反転を無効化(対照実験)")
    p.add_argument("--sweep", action="store_true")
    p.add_argument("--showcase", action="store_true")
    p.add_argument("--out", type=Path, default=None)
    a = p.parse_args(argv)

    cfg = replace(BASE_V5, initial_hand=a.hand, meld_min=a.meld_min,
                  meld_refill=a.meld_refill, winner_push=not a.no_push,
                  lone_reversal=not a.no_lone)

    if a.sweep:
        sweep(a.games, a.seed)
        return 0

    ais = sorted(STRATEGIES_V5) if a.ai == "both" else [a.ai]
    out: Dict[str, Any] = {}
    total_violations = 0
    for ai in ais:
        records = run(a.games, a.seed, ai, cfg, verbose_first=1 if a.showcase else 0)
        s = summarize(records, cfg)
        out[ai] = s
        total_violations += len(s["violations"])
        show(f"v5  AI={ai}  手札{cfg.initial_hand} メルド{cfg.meld_min}枚〜 "
             f"補充{cfg.meld_refill} 押付={'○' if cfg.winner_push else '×'} "
             f"反転={'○' if cfg.lone_reversal else '×'}", s)
        if a.showcase and records[0].rounds_log:
            print(f"\n--- 代表局 (seed={records[0].seed}) ---")
            for log in records[0].rounds_log:
                acts = " ".join(
                    f"P{x['seat']}:" + (x["kind"] if x["kind"] != "meld"
                                        else f"meld{x['size']}{x['block']}")
                    for x in log["actions"])
                push = (f" 押付P{log['push']['from']}→P{log['push']['to']}"
                        if log.get("push") else "")
                rev = " ★反転" if log["reversed"] else ""
                print(f"R{log['round']:>2} {log['topic']:<10} "
                      f"{log['hands_before']}→{log['hands_after']} [{acts}] "
                      f"勝者{log['winner']}{push}{rev}")

    print(f"\n★不変条件違反の総数: {total_violations} 件")
    if a.out:
        a.out.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"集計を書き出しました: {a.out}")
    return 1 if total_violations else 0


if __name__ == "__main__":
    sys.exit(main())
