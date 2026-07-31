"""複数試合の実行と統計集計。

    python3 simulation.py --games 100 --seed 20260727 --ai both
    python3 simulation.py --all --seed 20260727 --out results.json
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
from collections import Counter, defaultdict
from dataclasses import replace
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from cards import LONE_BLOCK
from game import GameRecord, play_game
from rules import BASE_RULES, RuleConfig
from strategies import STRATEGIES, make_factory

# 比較用のルール変種
VARIANTS: Dict[str, RuleConfig] = {
    "base": BASE_RULES,
    # 仮説3の対照実験:精算のブロック上限を撤廃する
    "no_block_limit": replace(BASE_RULES, meld_block_limit=0),
    # 同上:捨て札からの選択を一切許さない(全部山から補充)
    "no_discard_pick": replace(BASE_RULES, meld_block_limit=-1),
    # 4枚役の革命を次ラウンドから適用する(同ラウンド適用の是非)
    "revolution_next_round": replace(BASE_RULES, revolution_same_round=False),
    # 連続パスを許す
    "allow_consecutive_pass": replace(BASE_RULES, allow_consecutive_pass=True),
    # 5枚役を即上がりにせず、3・4枚役と同じ「見送り+精算」にする
    "no_instant_win": replace(BASE_RULES, five_meld_instant_win=False),
    # 仮説4の対照実験:お題選択という仕組み自体を外し、無作為なお題にする
    "random_topic": replace(BASE_RULES, topic_selection="random"),
    # 同上の緩和案:選択者は選ぶだけで、そのラウンドの順位勝負には出られない
    "chooser_sits_out": replace(BASE_RULES, chooser_may_play=False),
}

CHI2_CRIT_DF3_P05 = 7.815   # 自由度3・有意水準5%


def run_batch(
    n_games: int,
    seed: int,
    ai: str,
    cfg: RuleConfig = BASE_RULES,
    verbose_first: int = 0,
) -> List[GameRecord]:
    factory = make_factory(ai)
    records: List[GameRecord] = []
    for i in range(n_games):
        record = play_game(
            seed=seed + i,
            strategy_factory=factory,
            cfg=cfg,
            verbose=i < verbose_first,
            strategy_name=ai,
        )
        records.append(record)
    return records


# --- 集計 -----------------------------------------------------------------

def _histogram(values: Sequence[int], width: int = 10) -> Dict[str, int]:
    bins: Counter = Counter()
    for value in values:
        low = (value - 1) // width * width + 1
        bins[f"{low}-{low + width - 1}"] = bins[f"{low}-{low + width - 1}"] + 1
    return dict(sorted(bins.items(), key=lambda kv: int(kv[0].split("-")[0])))


def _chi_square_uniform(counts: Sequence[int]) -> float:
    total = sum(counts)
    if total == 0:
        return 0.0
    expected = total / len(counts)
    return sum((c - expected) ** 2 / expected for c in counts)


def summarize(records: Sequence[GameRecord], cfg: RuleConfig = BASE_RULES) -> Dict[str, Any]:
    n = len(records)
    finished = [r for r in records if r.finished]
    rounds = [r.rounds for r in finished]

    seat_wins = [0] * cfg.players
    for r in finished:
        if r.winner is not None:
            seat_wins[r.winner] += 1

    five_meld_games = [r for r in finished if r.win_type == "five_meld"]
    violations = [r for r in records if r.violation]

    # 仮説3:同一プレイヤーが同じブロックを集め続けていないか
    max_same_block_melds: List[int] = []
    same_block_pick_rate: List[float] = []
    for r in records:
        per_seat_block: Counter = Counter()
        same_picks = total_picks = 0
        for meld in r.melds:
            per_seat_block[(meld.seat, meld.block)] += 1
            for block in meld.picked_blocks:
                total_picks += 1
                if block == meld.block:
                    same_picks += 1
        max_same_block_melds.append(max(per_seat_block.values()) if per_seat_block else 0)
        if total_picks:
            same_block_pick_rate.append(same_picks / total_picks)

    picks_offered = sum(r.picks_offered for r in records)
    picks_taken = sum(r.picks_from_discard for r in records)

    def mean(values: Sequence[float]) -> float:
        return statistics.fmean(values) if values else 0.0

    return {
        "games": n,
        "finished": len(finished),
        "unfinished": n - len(finished) - len(violations),
        "rounds": {
            "mean": round(mean(rounds), 2),
            "median": statistics.median(rounds) if rounds else 0,
            "stdev": round(statistics.pstdev(rounds), 2) if len(rounds) > 1 else 0.0,
            "min": min(rounds) if rounds else 0,
            "max": max(rounds) if rounds else 0,
            "histogram": _histogram(rounds),
        },
        "seat_wins": seat_wins,
        "seat_win_rate": [round(w / len(finished), 4) if finished else 0.0 for w in seat_wins],
        "seat_chi2": round(_chi_square_uniform(seat_wins), 3),
        "seat_chi2_significant": _chi_square_uniform(seat_wins) > CHI2_CRIT_DF3_P05,
        "five_meld_games": len(five_meld_games),
        "five_meld_rate": round(len(five_meld_games) / n, 4) if n else 0.0,
        # 5枚役が配札直後(1ラウンド目)だったか、道中で組み上がったか
        "five_meld_rounds": sorted(r.rounds for r in five_meld_games),
        "five_meld_from_deal": sum(1 for r in five_meld_games if r.rounds == 1),
        "meld3_per_game": round(mean([r.meld3 for r in records]), 2),
        "meld4_per_game": round(mean([r.meld4 for r in records]), 2),
        "games_with_meld4": sum(1 for r in records if r.meld4 > 0),
        "meld4_game_rate": round(sum(1 for r in records if r.meld4 > 0) / n, 4) if n else 0.0,
        "revolution_toggles": {
            "mean": round(mean([r.revolution_toggles for r in records]), 2),
            "distribution": dict(sorted(Counter(r.revolution_toggles for r in records).items())),
            "ended_in_revolution": sum(1 for r in records if r.revolution_at_end),
        },
        # 5枚役が宣言可能な「窓」の長さ(手札5枚の人が1人でもいるラウンド数)
        "full_hand_window": {
            "last_round_mean": round(mean([r.last_round_with_full_hand for r in records]), 2),
            "last_round_dist": dict(
                sorted(Counter(r.last_round_with_full_hand for r in records).items())
            ),
            "dead_rounds_mean": round(mean([r.rounds_all_below_full for r in records]), 2),
        },
        "chooser_edge": {
            "battles": sum(r.chooser_battles for r in records),
            "wins": sum(r.chooser_wins for r in records),
            "expected": round(sum(r.chooser_expected_wins for r in records), 1),
            "win_rate": round(
                sum(r.chooser_wins for r in records) / sum(r.chooser_battles for r in records), 4
            ) if sum(r.chooser_battles for r in records) else 0.0,
            "expected_rate": round(
                sum(r.chooser_expected_wins for r in records)
                / sum(r.chooser_battles for r in records), 4
            ) if sum(r.chooser_battles for r in records) else 0.0,
        },
        "passes_per_game": round(mean([r.passes for r in records]), 2),
        "battles_per_game": round(mean([r.battles for r in records]), 2),
        "solo_wins_per_game": round(mean([r.solo_wins for r in records]), 2),
        "all_pass_rounds_per_game": round(mean([r.all_pass_rounds for r in records]), 3),
        "deck_reshuffles_per_game": round(mean([r.deck_reshuffles for r in records]), 2),
        "emergency_reshuffles_total": sum(r.emergency_reshuffles for r in records),
        "final_hands_mean": [
            round(mean([r.final_hands[s] for r in finished if r.final_hands]), 2)
            for s in range(cfg.players)
        ],
        "block_bias": {
            "max_same_block_melds_mean": round(mean(max_same_block_melds), 2),
            "max_same_block_melds_max": max(max_same_block_melds) if max_same_block_melds else 0,
            "max_block_in_hand_dist": dict(
                sorted(Counter(r.max_block_in_hand for r in records).items())
            ),
            "max_block_in_hand_mean": round(mean([r.max_block_in_hand for r in records]), 2),
            # 「同ブロックを5枚まで溜め込めた」試合の割合(偏り集めが通ったか)
            "block5_rate": round(
                sum(1 for r in records if r.max_block_in_hand >= 5) / n, 4
            ) if n else 0.0,
            "block4plus_rate": round(
                sum(1 for r in records if r.max_block_in_hand >= 4) / n, 4
            ) if n else 0.0,
            "same_block_pick_rate": round(mean(same_block_pick_rate), 4),
            "pick_uptake_rate": round(picks_taken / picks_offered, 4) if picks_offered else 0.0,
        },
        "violations": [
            {"seed": r.seed, "rounds": r.rounds, "detail": r.violation} for r in violations
        ],
        "violation_count": len(violations),
    }


# --- 出力 -----------------------------------------------------------------

def print_summary(title: str, s: Dict[str, Any], cfg: RuleConfig = BASE_RULES) -> None:
    print(f"\n=== {title} ===")
    print(f"試合数: {s['games']}  決着: {s['finished']}  未決着: {s['unfinished']}  "
          f"不変条件違反: {s['violation_count']}")
    r = s["rounds"]
    print(f"決着ラウンド数: 平均 {r['mean']}  中央値 {r['median']}  標準偏差 {r['stdev']}  "
          f"範囲 {r['min']}〜{r['max']}")
    print("  分布: " + "  ".join(f"{k}:{v}" for k, v in r["histogram"].items()))
    rates = "  ".join(
        f"P{i + 1} {w}({s['seat_win_rate'][i]:.0%})" for i, w in enumerate(s["seat_wins"])
    )
    print(f"座席別勝利: {rates}")
    print(f"  χ²(df=3) = {s['seat_chi2']}  "
          f"{'★有意差あり' if s['seat_chi2_significant'] else '有意差なし(< 7.815)'}")
    print(f"5枚役による即上がり: {s['five_meld_games']}試合 ({s['five_meld_rate']:.1%})  "
          f"うち配札直後(R1): {s['five_meld_from_deal']}試合  "
          f"発生ラウンド: {s['five_meld_rounds']}")
    print(f"3枚役: 平均 {s['meld3_per_game']}回/試合   "
          f"4枚役: 平均 {s['meld4_per_game']}回/試合 "
          f"(発生した試合 {s['games_with_meld4']} = {s['meld4_game_rate']:.1%})")
    rev = s["revolution_toggles"]
    print(f"革命トグル: 平均 {rev['mean']}回  分布 {rev['distribution']}  "
          f"革命中に終局 {rev['ended_in_revolution']}試合")
    w = s["full_hand_window"]
    print(f"5枚役が可能な窓: 手札5枚の人がいた最終ラウンド 平均 {w['last_round_mean']}  "
          f"分布 {w['last_round_dist']}")
    print(f"  → 誰も5枚を持たない(=5枚役が不可能な)ラウンド数 平均 {w['dead_rounds_mean']}")
    c = s["chooser_edge"]
    print(f"お題選択者の勝率(自分が選んだお題の勝負に参加した回): "
          f"{c['wins']}/{c['battles']} = {c['win_rate']:.1%}  "
          f"(無作為なら {c['expected_rate']:.1%})  "
          f"差 {c['win_rate'] - c['expected_rate']:+.1%}")
    print(f"パス: 平均 {s['passes_per_game']}回/試合   "
          f"勝負成立: {s['battles_per_game']}回/試合   "
          f"単独勝利: {s['solo_wins_per_game']}回/試合   "
          f"全員パス: {s['all_pass_rounds_per_game']}回/試合")
    print(f"山札リセット: 平均 {s['deck_reshuffles_per_game']}回/試合  "
          f"(補充中の緊急リセット 合計 {s['emergency_reshuffles_total']}回)")
    print(f"終局時の平均手札: {s['final_hands_mean']}")
    b = s["block_bias"]
    print(f"ブロック偏り: 同一プレイヤー×同一ブロックのメルド最大回数 "
          f"平均 {b['max_same_block_melds_mean']} / 最大 {b['max_same_block_melds_max']}")
    print(f"  手札の同ブロック最大枚数: 平均 {b['max_block_in_hand_mean']}  "
          f"分布 {b['max_block_in_hand_dist']}")
    print(f"  4枚到達 {b['block4plus_rate']:.1%} / 5枚到達 {b['block5_rate']:.1%}")
    print(f"  精算で捨て札から取った割合: {b['pick_uptake_rate']:.1%}  "
          f"うちメルドと同ブロック: {b['same_block_pick_rate']:.1%}")
    if s["violations"]:
        print("!!! 不変条件違反 !!!")
        for v in s["violations"]:
            print(f"  seed={v['seed']} R{v['rounds']}: {v['detail']}")


def showcase(record: GameRecord) -> None:
    print(f"\n--- 代表局 (seed={record.seed}, AI={record.strategy}) ---")
    for log in record.rounds_log:
        acts = " ".join(
            f"P{a['seat']}:" + (
                a["kind"] if a["kind"] != "meld" else f"meld{a['size']}{a['block']}"
            )
            for a in log["actions"]
        )
        rev = "革命" if log["revolution_after"] else "平常"
        win = f"勝者P{log['winner']}" if log["winner"] else "勝者なし"
        print(f"R{log['round']:>3} 選者P{log['chooser']} {log['topic']} "
              f"手札{log['hands_before']}→{log['hands_after']} 山{log['deck']:>2} 捨{log['discard']:>2} "
              f"[{acts}] {win} {rev}")
    print(f"結果: 勝者P{(record.winner or 0) + 1} ({record.win_type}) "
          f"{record.rounds}ラウンド 最終手札{record.final_hands}")


def write_jsonl(records: Sequence[GameRecord], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fp:
        for record in records:
            fp.write(json.dumps(record.to_json(), ensure_ascii=False) + "\n")


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="OUT of 47 v4 バランス検証シミュレーション")
    parser.add_argument("--games", type=int, default=100, help="AIごとの試合数(既定100)")
    parser.add_argument("--seed", type=int, default=20260727, help="乱数シード")
    parser.add_argument("--ai", default="both",
                        choices=sorted(STRATEGIES) + ["both"], help="使用するAI")
    parser.add_argument("--variant", default="base", choices=sorted(VARIANTS), help="ルール変種")
    parser.add_argument("--all", action="store_true",
                        help="両AI + 全ルール変種を実行して比較する")
    parser.add_argument("--showcase", action="store_true", help="代表局の進行を表示する")
    parser.add_argument("--out", type=Path, default=None, help="集計結果をJSONで保存")
    parser.add_argument("--jsonl", type=Path, default=None, help="1試合1行の生ログを保存")
    args = parser.parse_args(argv)

    ais = sorted(STRATEGIES) if args.ai == "both" else [args.ai]
    cfg = VARIANTS[args.variant]
    result: Dict[str, Any] = {"seed": args.seed, "games_per_ai": args.games, "summaries": {}}
    all_records: List[GameRecord] = []

    for ai in ais:
        records = run_batch(args.games, args.seed, ai, cfg,
                            verbose_first=1 if args.showcase else 0)
        all_records.extend(records)
        s = summarize(records, cfg)
        result["summaries"][f"{args.variant}/{ai}"] = s
        print_summary(f"ルール={args.variant}  AI={ai}", s, cfg)
        if args.showcase and records[0].rounds_log:
            showcase(records[0])

    if args.all:
        print("\n\n########## ルール変種の比較 ##########")
        rows = []
        for variant, vcfg in VARIANTS.items():
            for ai in sorted(STRATEGIES):
                records = run_batch(args.games, args.seed, ai, vcfg)
                s = summarize(records, vcfg)
                if variant != args.variant:
                    result["summaries"][f"{variant}/{ai}"] = s
                rows.append((variant, ai, s))
                if variant != args.variant:
                    print_summary(f"ルール={variant}  AI={ai}", s, vcfg)

        print("\n--- 一覧 ---")
        header = (f"{'変種':<23}{'AI':<10}{'平均R':>7}{'5枚役':>7}{'4枚役試合':>9}"
                  f"{'3枚/試':>8}{'同ブロ4+':>9}{'同ブロ5':>8}{'違反':>6}")
        print(header)
        print("-" * 80)
        for variant, ai, s in rows:
            b = s["block_bias"]
            print(f"{variant:<23}{ai:<10}{s['rounds']['mean']:>7.1f}"
                  f"{s['five_meld_rate']:>7.1%}{s['meld4_game_rate']:>9.1%}"
                  f"{s['meld3_per_game']:>8.1f}{b['block4plus_rate']:>9.1%}"
                  f"{b['block5_rate']:>8.1%}{s['violation_count']:>6}")

    total_violations = sum(
        s["violation_count"] for s in result["summaries"].values()
    )
    print(f"\n★不変条件違反の総数: {total_violations} 件")

    if args.jsonl:
        write_jsonl(all_records, args.jsonl)
        print(f"生ログを書き出しました: {args.jsonl} ({len(all_records)}試合)")
    if args.out:
        args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"集計を書き出しました: {args.out}")
    return 1 if total_violations else 0


if __name__ == "__main__":
    sys.exit(main())
