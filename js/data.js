/* =========================================================================
 * OUT of 47 — カード・お題データ
 *
 * ★データポリシー(企画書 P0 / リスク3 参照)
 *   各お題の「上位」「下位」は公開統計を参考にした実順位ベース。
 *   中位の順序は、地方バイアス + お題ごとの決定的ハッシュで補完した
 *   【開発用参考データ】であり、正確な統計順位ではない。
 *   正式版では出典付きの完全データに差し替える(構造は差し替え可能)。
 * ========================================================================= */
(function (g) {
  "use strict";
  const OO = (g.OO47 = g.OO47 || {});

  // --- 47都道府県とブロック(v5ルール準拠) -----------------------------
  // A: 東北・関東13 / B: 中部9 / C: 近畿・中国12 / D: 四国・九州11 / L: 一匹狼2
  const BLOCKS = {
    A: ["青森", "岩手", "宮城", "秋田", "山形", "福島", "茨城", "栃木", "群馬", "埼玉", "千葉", "東京", "神奈川"],
    B: ["新潟", "富山", "石川", "福井", "山梨", "長野", "岐阜", "静岡", "愛知"],
    C: ["三重", "滋賀", "京都", "大阪", "兵庫", "奈良", "和歌山", "鳥取", "島根", "岡山", "広島", "山口"],
    D: ["徳島", "香川", "愛媛", "高知", "福岡", "佐賀", "長崎", "熊本", "大分", "宮崎", "鹿児島"],
    L: ["北海道", "沖縄"],
  };
  const BLOCK_INFO = {
    A: { label: "東", name: "東北・関東", color: "#e4574f" },
    B: { label: "中", name: "中部", color: "#e0a028" },
    C: { label: "西", name: "近畿・中国", color: "#3f9e6a" },
    D: { label: "南", name: "四国・九州", color: "#4d82d8" },
    L: { label: "狼", name: "一匹狼", color: "#9b5fd0" },
  };
  const ALL_PREFS = [];
  const BLOCK_OF = {};
  for (const b of ["A", "B", "C", "D", "L"]) {
    for (const n of BLOCKS[b]) {
      ALL_PREFS.push(n);
      BLOCK_OF[n] = b;
    }
  }
  if (ALL_PREFS.length !== 47) throw new Error("カード枚数が47ではない: " + ALL_PREFS.length);

  // --- お題定義 ----------------------------------------------------------
  // top: 実順位ベースの上位(1位から順) / bottom: 実順位ベースの下位(最下位が末尾)
  // bias: 中位補完のブロック補正 / note: 同率などの注記
  const TOPICS_RAW = [
    { id: "area", emoji: "🗾", title: "面積の広さ", src: "国土地理院 全国都道府県市区町村別面積調",
      top: ["北海道", "岩手", "福島", "長野", "新潟", "秋田", "岐阜", "青森", "山形", "鹿児島"],
      bottom: ["神奈川", "沖縄", "東京", "大阪", "香川"] },
    { id: "pop", emoji: "👥", title: "人口の多さ", src: "総務省 人口推計",
      top: ["東京", "神奈川", "大阪", "愛知", "埼玉", "千葉", "兵庫", "福岡", "北海道", "静岡"],
      bottom: ["福井", "徳島", "高知", "島根", "鳥取"] },
    { id: "density", emoji: "🏙️", title: "人口密度", src: "総務省 人口推計 / 国土地理院",
      top: ["東京", "大阪", "神奈川", "埼玉", "愛知", "千葉", "福岡", "兵庫", "沖縄", "京都"],
      bottom: ["高知", "島根", "秋田", "岩手", "北海道"] },
    { id: "snow", emoji: "❄️", title: "年間降雪量", src: "気象庁 平年値(県庁所在地)",
      top: ["青森", "北海道", "山形", "新潟", "富山", "石川", "福井", "秋田", "長野", "岐阜"],
      bottom: ["高知", "和歌山", "静岡", "宮崎", "沖縄"] },
    { id: "temp", emoji: "🌡️", title: "年平均気温の高さ", src: "気象庁 平年値(県庁所在地)",
      top: ["沖縄", "鹿児島", "宮崎", "長崎", "福岡", "高知", "熊本", "大分", "和歌山"],
      bottom: ["山形", "長野", "秋田", "岩手", "青森", "北海道"] },
    { id: "rice", emoji: "🌾", title: "米の収穫量", src: "農林水産省 作物統計",
      top: ["新潟", "北海道", "秋田", "山形", "宮城", "福島", "茨城", "栃木", "千葉", "青森"],
      bottom: ["山梨", "大阪", "神奈川", "沖縄", "東京"] },
    { id: "apple", emoji: "🍎", title: "りんごの収穫量", src: "農林水産省 果樹生産出荷統計",
      top: ["青森", "長野", "岩手", "山形", "福島", "秋田"],
      bottom: ["宮崎", "鹿児島", "沖縄"], bias: { A: 0.35, B: 0.15, D: -0.4 } },
    { id: "mikan", emoji: "🍊", title: "みかんの収穫量", src: "農林水産省 果樹生産出荷統計",
      top: ["和歌山", "愛媛", "静岡", "熊本", "長崎", "佐賀"],
      bottom: ["秋田", "青森", "北海道"], bias: { D: 0.3, C: 0.2, A: -0.4 } },
    { id: "grape", emoji: "🍇", title: "ぶどうの収穫量", src: "農林水産省 果樹生産出荷統計",
      top: ["山梨", "長野", "山形", "岡山", "福岡", "北海道"],
      bottom: ["沖縄"] },
    { id: "cucumber", emoji: "🥒", title: "きゅうりの収穫量", src: "農林水産省 野菜生産出荷統計",
      top: ["宮崎", "群馬", "埼玉", "福島", "千葉"], bottom: [] },
    { id: "pepper", emoji: "🫑", title: "ピーマンの収穫量", src: "農林水産省 野菜生産出荷統計",
      top: ["茨城", "宮崎", "鹿児島", "高知", "岩手"], bottom: [] },
    { id: "sweetpotato", emoji: "🍠", title: "さつまいもの収穫量", src: "農林水産省 作物統計",
      top: ["鹿児島", "茨城", "千葉", "宮崎", "徳島"], bottom: [], bias: { D: 0.2, A: -0.1 } },
    { id: "milk", emoji: "🥛", title: "生乳の生産量", src: "農林水産省 牛乳乳製品統計",
      top: ["北海道", "栃木", "熊本", "岩手", "群馬"],
      bottom: ["和歌山", "奈良", "沖縄"] },
    { id: "fishery", emoji: "🐟", title: "漁獲量", src: "農林水産省 海面漁業生産統計",
      top: ["北海道", "茨城", "長崎", "静岡", "宮城", "三重"],
      bottom: ["栃木", "群馬", "埼玉", "山梨", "長野", "岐阜", "滋賀", "奈良"],
      note: "内陸8県は海面漁業0のため同率(順序は便宜上)" },
    { id: "coast", emoji: "🏖️", title: "海岸線の長さ", src: "国土交通省 海岸統計",
      top: ["北海道", "長崎", "鹿児島", "沖縄", "愛媛"],
      bottom: ["富山", "山形", "奈良", "滋賀", "岐阜", "長野", "山梨", "埼玉", "群馬", "栃木"],
      note: "内陸8県は海岸線0のため同率(順序は便宜上)" },
    { id: "onsen", emoji: "♨️", title: "温泉の源泉数", src: "環境省 温泉利用状況",
      top: ["大分", "鹿児島", "静岡", "北海道", "熊本"],
      bottom: ["埼玉", "大阪", "沖縄"] },
    { id: "shrine", emoji: "⛩️", title: "神社の数", src: "文化庁 宗教年鑑",
      top: ["新潟", "兵庫", "福岡", "愛知", "岐阜"],
      bottom: ["沖縄"] },
    { id: "temple", emoji: "🛕", title: "寺院の数", src: "文化庁 宗教年鑑",
      top: ["愛知", "大阪", "兵庫", "滋賀", "京都"],
      bottom: ["高知", "宮崎", "沖縄"] },
    { id: "lifespan", emoji: "🌸", title: "平均寿命の長さ", src: "厚生労働省 都道府県別生命表",
      top: ["長野", "滋賀", "福井", "奈良", "京都", "熊本"],
      bottom: ["栃木", "茨城", "岩手", "秋田", "青森"] },
    { id: "sunshine", emoji: "☀️", title: "日照時間", src: "気象庁 平年値(県庁所在地)",
      top: ["山梨", "高知", "宮崎", "静岡", "愛知", "群馬"],
      bottom: ["富山", "山形", "新潟", "青森", "秋田"] },
    { id: "car", emoji: "🚗", title: "1世帯あたりの自動車保有台数", src: "自動車検査登録情報協会",
      top: ["福井", "富山", "山形", "群馬", "栃木", "茨城", "長野"],
      bottom: ["兵庫", "京都", "神奈川", "大阪", "東京"] },
    { id: "ski", emoji: "🎿", title: "スキー場の数", src: "観光庁資料ほか",
      top: ["長野", "新潟", "北海道", "群馬", "岐阜"],
      bottom: ["香川", "佐賀", "長崎", "沖縄"], bias: { B: 0.25, A: 0.1, D: -0.3 } },
    { id: "airport", emoji: "✈️", title: "空港の数", src: "国土交通省 空港一覧",
      top: ["北海道", "沖縄", "鹿児島", "東京", "長崎"],
      bottom: ["神奈川", "京都", "奈良", "岐阜", "山梨"],
      note: "空港0の県は同率(順序は便宜上)" },
    { id: "treasure", emoji: "📜", title: "国宝の件数", src: "文化庁 国指定文化財等データベース",
      top: ["東京", "京都", "奈良", "滋賀", "大阪"],
      bottom: ["徳島", "宮崎"] },
    { id: "gyoza", emoji: "🥟", title: "餃子の消費額", src: "総務省 家計調査(県庁所在市を県値として使用)",
      top: ["栃木", "静岡", "宮崎", "鹿児島", "京都"], bottom: [] },
    { id: "maxtemp", emoji: "🔥", title: "最高気温の記録", src: "気象庁 歴代全国ランキング",
      top: ["埼玉", "静岡", "岐阜", "高知", "山形", "群馬"],
      bottom: ["沖縄"],
      note: "沖縄は歴代最高気温が全国最下位級(猛暑日がほぼ無い)" },
  ];

  // --- 中位補完(決定的) -------------------------------------------------
  // 文字列ハッシュ → [0,1)。お題id+県名で固定なので、順位は毎回同じ。
  function hash01(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
    return (h >>> 0) / 4294967296;
  }

  function buildOrder(t) {
    const fixed = new Set([...t.top, ...t.bottom]);
    for (const n of fixed) {
      if (!(n in BLOCK_OF)) throw new Error(`${t.id}: 未知の県名 ${n}`);
    }
    if (fixed.size !== t.top.length + t.bottom.length) {
      throw new Error(`${t.id}: top/bottom に重複がある`);
    }
    const rest = ALL_PREFS.filter((n) => !fixed.has(n));
    const bias = t.bias || {};
    rest.sort((a, b) => {
      const sa = (bias[BLOCK_OF[a]] || 0) + hash01(t.id + a);
      const sb = (bias[BLOCK_OF[b]] || 0) + hash01(t.id + b);
      return sb - sa;
    });
    const order = [...t.top, ...rest, ...t.bottom];
    if (order.length !== 47 || new Set(order).size !== 47) {
      throw new Error(`${t.id}: 順位が47件の順列になっていない`);
    }
    return order;
  }

  // 地方色チップ(お題ごとに最も順位が良いブロックを算出。演出用)
  function regionHint(ranks) {
    let best = null, bestMean = Infinity;
    for (const b of ["A", "B", "C", "D"]) {
      const mean = BLOCKS[b].reduce((s, n) => s + ranks[n], 0) / BLOCKS[b].length;
      if (mean < bestMean) { bestMean = mean; best = b; }
    }
    return bestMean <= 20 ? best : null; // はっきり偏っているときだけ表示
  }

  const TOPICS = TOPICS_RAW.map((t) => {
    const order = buildOrder(t);
    const ranks = {};
    order.forEach((n, i) => (ranks[n] = i + 1));
    return {
      id: t.id, emoji: t.emoji, title: t.title, src: t.src, note: t.note || null,
      ranks, order,
      top1: order[0], last: order[46],
      curatedTop: t.top.length, curatedBottom: t.bottom.length,
      hint: regionHint(ranks),
      rank(card) { return this.ranks[card]; },
    };
  });

  OO.BLOCKS = BLOCKS;
  OO.BLOCK_INFO = BLOCK_INFO;
  OO.ALL_PREFS = ALL_PREFS;
  OO.BLOCK_OF = BLOCK_OF;
  OO.TOPICS = TOPICS;
  OO.DATA_DISCLAIMER =
    "順位データ:上位・下位は公開統計参考、中位は開発用の暫定順位です。";
})(globalThis);
