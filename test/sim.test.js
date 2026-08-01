/* =========================================================================
 * ヘッドレス検証: JSエンジンをAI同士で大量対戦させ、
 *   1. データ整合性(各お題が47件の順列か)
 *   2. 不変条件(総枚数47 / 手札0以上)違反ゼロ
 *   3. 技量ラダー(heuristic > naive > random)が実データでも成立するか
 *   4. 決着ラウンド・座席公平性がシミュレーション(企画書)と整合するか
 * を確認する。違反があれば exit 1。
 *
 *   node test/sim.test.js --games 2000 --seed 7
 * ========================================================================= */
"use strict";
require("../js/data.js");
require("../js/engine.js");
require("../js/ai.js");

const OO = globalThis.OO47;
const { Game, AI, TOPICS, BLOCK_OF } = OO;

const args = process.argv.slice(2);
function opt(name, dflt) {
  const i = args.indexOf("--" + name);
  return i >= 0 ? Number(args[i + 1]) : dflt;
}
const GAMES = opt("games", 2000);
const SEED = opt("seed", 20260731);

let failures = 0;
function check(cond, msg) {
  if (cond) console.log("  ok  " + msg);
  else { failures++; console.error("  NG  " + msg); }
}

// --- 1. データ整合性 ------------------------------------------------------
console.log("== データ整合性 ==");
check(TOPICS.length >= 100, `お題数 ${TOPICS.length} >= 100`);
let dataOk = true;
let tieTopics = 0;
for (const t of TOPICS) {
  // 同率対応: 47県すべてに順位があり、競技ランキングとして整合していること
  const ranks = Object.values(t.ranks);
  if (ranks.length !== 47) { dataOk = false; console.error("    47県でない: " + t.id); continue; }
  const byRank = {};
  for (const r of ranks) byRank[r] = (byRank[r] || 0) + 1;
  let expect = 1;
  for (const r of Object.keys(byRank).map(Number).sort((a, b) => a - b)) {
    if (r !== expect) { dataOk = false; console.error(`    順位が飛んでいる: ${t.id} rank=${r} expect=${expect}`); break; }
    expect = r + byRank[r];
  }
  if (Object.keys(byRank).length < 47) tieTopics++;
}
check(dataOk, "全お題が競技ランキング(同率対応)として整合");
check(tieTopics >= 10, `同率グループを持つお題 ${tieTopics}題 >= 10(引き分けルールが機能する)`);

// ブロック間の偏り: 全お題平均の各ブロック平均順位が概ね均衡していること
{
  const { BLOCKS } = OO;
  const means = {};
  for (const b of ["A", "B", "C", "D"]) {
    let s = 0;
    for (const t of TOPICS) for (const n of BLOCKS[b]) s += t.ranks[n];
    means[b] = s / (TOPICS.length * BLOCKS[b].length);
  }
  const vals = Object.values(means);
  const spread = Math.max(...vals) - Math.min(...vals);
  console.log("  ブロック平均順位: " +
    Object.entries(means).map(([b, v]) => `${b}=${v.toFixed(1)}`).join(" ") +
    `  最大差 ${spread.toFixed(1)}`);
  check(spread < 5, `ブロック間の平均順位差 ${spread.toFixed(1)} < 5(お題全体で特定ブロックが有利になっていない)`);
}
check(Object.keys(BLOCK_OF).length === 47, "カード47枚");
{
  const n = { A: 0, B: 0, C: 0, D: 0, L: 0 };
  for (const b of Object.values(BLOCK_OF)) n[b]++;
  check(n.A === 13 && n.B === 9 && n.C === 12 && n.D === 11 && n.L === 2,
    `ブロック構成 A13/B9/C12/D11/L2 (実測 ${JSON.stringify(n)})`);
}

// --- ゲーム実行ヘルパ ------------------------------------------------------
function playOne(seed, ais) {
  const game = new Game({ seed });
  while (!game.over) {
    const actions = [];
    for (let s = 0; s < 4; s++) actions.push(ais[s].chooseAction(game.viewFor(s)));
    const { pendingPush } = game.resolve(actions);
    if (pendingPush) {
      const { target, card } = ais[pendingPush.seat].choosePush(game.viewFor(pendingPush.seat));
      game.applyPush(target, card);
    }
    game.endRound();
  }
  return game;
}

function batch(n, seedBase, aiIds) {
  const ais = aiIds.map((id) => AI[id]);
  const stats = {
    rounds: [], seatWins: [0, 0, 0, 0], winType: {}, melds: 0, reversals: 0, voids: 0,
    maxHand: 0, violations: 0, timeouts: 0, byAi: {},
  };
  for (const id of aiIds) stats.byAi[id] = 0;
  for (let i = 0; i < n; i++) {
    let game;
    try {
      game = playOne(seedBase + i, ais);
    } catch (e) {
      stats.violations++;
      console.error("    違反 seed=" + (seedBase + i) + ": " + e.message);
      continue;
    }
    stats.rounds.push(game.round);
    stats.seatWins[game.winner]++;
    stats.byAi[aiIds[game.winner]]++;
    stats.winType[game.winType] = (stats.winType[game.winType] || 0) + 1;
    stats.melds += game.record.melds;
    stats.reversals += game.record.reversals;
    stats.voids += game.record.voids;
    stats.maxHand = Math.max(stats.maxHand, ...game.handCounts, 0);
    if (game.winType === "timeout") stats.timeouts++;
  }
  return stats;
}

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const chi2 = (w) => {
  const e = w.reduce((s, x) => s + x, 0) / w.length;
  return w.reduce((s, x) => s + (x - e) ** 2 / e, 0);
};

// --- 2. 不変条件 + 基本統計(同型AI) --------------------------------------
for (const id of ["random", "naive", "heuristic"]) {
  console.log(`\n== ${id} x4  ${GAMES}試合 ==`);
  const s = batch(GAMES, SEED, [id, id, id, id]);
  const rMean = mean(s.rounds);
  const x2 = chi2(s.seatWins);
  console.log(`  決着 平均${rMean.toFixed(2)}R  範囲${Math.min(...s.rounds)}-${Math.max(...s.rounds)}` +
    `  座席${JSON.stringify(s.seatWins)} χ²=${x2.toFixed(2)}` +
    `  勝ち方${JSON.stringify(s.winType)}  メルド${(s.melds / GAMES).toFixed(2)}/試合` +
    `  反転${(s.reversals / GAMES).toFixed(2)}/試合  無効試合${(s.voids / GAMES).toFixed(2)}/試合  最大手札${s.maxHand}`);
  check(s.violations === 0, "不変条件違反 0件");
  check(s.timeouts === 0, "打ち切り(200R) 0件");
  check(rMean > 4 && rMean < 30, `平均ラウンド ${rMean.toFixed(1)} が 4〜30 の範囲`);
  check(x2 < 16.27, `座席χ² ${x2.toFixed(2)} < 16.27 (df=3, p=.001)`);
  check(s.voids / GAMES < 3, `無効試合 ${(s.voids / GAMES).toFixed(2)}回/試合 < 3(引き分けで停滞しない)`);
}

// --- 3. 技量ラダー(混成2v2) ----------------------------------------------
console.log(`\n== 技量ラダー(2v2混成 ${GAMES}試合) ==`);
{
  const s1 = batch(GAMES, SEED + 555, ["heuristic", "naive", "heuristic", "naive"]);
  const h = s1.byAi.heuristic / (s1.byAi.heuristic + s1.byAi.naive);
  console.log(`  heuristic vs naive : ${(h * 100).toFixed(1)}% : ${((1 - h) * 100).toFixed(1)}%`);
  check(h > 0.51, `heuristic が naive に勝ち越す (${(h * 100).toFixed(1)}%)`);

  const s2 = batch(GAMES, SEED + 999, ["naive", "random", "naive", "random"]);
  const n = s2.byAi.naive / (s2.byAi.naive + s2.byAi.random);
  console.log(`  naive vs random    : ${(n * 100).toFixed(1)}% : ${((1 - n) * 100).toFixed(1)}%`);
  check(n > 0.6, `naive が random に大きく勝ち越す (${(n * 100).toFixed(1)}%)`);
}

// --- 4. 再現性 -------------------------------------------------------------
console.log("\n== 再現性 ==");
{
  const a = playOne(12345, [AI.heuristic, AI.heuristic, AI.heuristic, AI.heuristic]);
  const b = playOne(12345, [AI.heuristic, AI.heuristic, AI.heuristic, AI.heuristic]);
  check(a.round === b.round && a.winner === b.winner,
    `同シードで同結果 (R${a.round} 勝者P${a.winner + 1})`);
}

console.log(failures === 0 ? "\n★ 全チェック通過" : `\n★ 失敗 ${failures}件`);
process.exit(failures === 0 ? 0 : 1);
