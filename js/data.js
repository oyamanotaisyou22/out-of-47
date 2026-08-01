/* =========================================================================
 * OUT of 47 — カード・お題データ(v6)
 *
 * ★データポリシー
 *   ・top / bottom は公開統計を参考にした実順位ベース。
 *   ・配列要素が配列のものは「同順位(同値)グループ」= 実在の同率
 *     (例: 海岸線0の内陸8県、最高気温41.1℃の埼玉・静岡)。
 *     勝負の1位が同率なら引き分け=無効試合になる(ルールv6)。
 *   ・中位の順序は地方バイアス+決定的ハッシュで補完した開発用参考値。
 *   ・正式データへの差し替えは TOPICS_RAW に行を足す/直すだけ。
 *     検証は test/sim.test.js が行う(47件の順列・同率の整合)。
 * ========================================================================= */
(function (g) {
  "use strict";
  const OO = (g.OO47 = g.OO47 || {});

  // --- 47都道府県とブロック(v5ルール準拠) -----------------------------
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
    for (const n of BLOCKS[b]) { ALL_PREFS.push(n); BLOCK_OF[n] = b; }
  }
  if (ALL_PREFS.length !== 47) throw new Error("カード枚数が47ではない");

  // 海のない8県(海岸線・海面漁業などで実在の0同率グループ)
  const INLAND8 = ["栃木", "群馬", "埼玉", "山梨", "長野", "岐阜", "滋賀", "奈良"];

  // --- お題定義 ----------------------------------------------------------
  // top: 1位から / bottom: 最下位が末尾 / 配列要素の配列 = 実在の同率グループ
  const 農 = "農林水産省 作物統計・生産出荷統計";
  const 家 = "総務省 家計調査(県庁所在市の値を県の代表値として使用)";
  const 気 = "気象庁 平年値(県庁所在地)";
  const 厚 = "厚生労働省 統計";
  const 総 = "総務省 統計";

  const TOPICS_RAW = [
    // ===== 地理・気象 (14) =====
    { id: "area", emoji: "🗾", title: "面積の広さ", src: "国土地理院",
      top: ["北海道", "岩手", "福島", "長野", "新潟", "秋田", "岐阜", "青森", "山形", "鹿児島"],
      bottom: ["神奈川", "沖縄", "東京", "大阪", "香川"] },
    { id: "pop", emoji: "👥", title: "人口の多さ", src: "総務省 人口推計",
      top: ["東京", "神奈川", "大阪", "愛知", "埼玉", "千葉", "兵庫", "福岡", "北海道", "静岡"],
      bottom: ["福井", "徳島", "高知", "島根", "鳥取"] },
    { id: "density", emoji: "🏙️", title: "人口密度", src: "総務省 人口推計",
      top: ["東京", "大阪", "神奈川", "埼玉", "愛知", "千葉", "福岡", "兵庫", "沖縄", "京都"],
      bottom: ["高知", "島根", "秋田", "岩手", "北海道"] },
    { id: "snow", emoji: "❄️", title: "年間降雪量", src: 気,
      top: ["青森", "北海道", "山形", "新潟", "富山", "石川", "福井", "秋田", "長野", "岐阜"],
      bottom: ["高知", "和歌山", "静岡", "宮崎", "沖縄"] },
    { id: "temp", emoji: "🌡️", title: "年平均気温の高さ", src: 気,
      top: ["沖縄", "鹿児島", "宮崎", "長崎", "福岡", "高知", "熊本", "大分", "和歌山"],
      bottom: ["山形", "長野", "秋田", "岩手", "青森", "北海道"] },
    { id: "maxtemp", emoji: "🔥", title: "最高気温の記録", src: "気象庁 歴代ランキング",
      top: [["埼玉", "静岡"], "岐阜", "高知", "山形", "群馬"],
      bottom: ["沖縄"],
      note: "熊谷と浜松が41.1℃で同率1位。沖縄は猛暑日がほぼ無く歴代最高が全国最下位級" },
    { id: "sunshine", emoji: "☀️", title: "日照時間", src: 気,
      top: ["山梨", "高知", "宮崎", "静岡", "愛知", "群馬"],
      bottom: ["富山", "山形", "新潟", "青森", "秋田"] },
    { id: "rain", emoji: "☔", title: "年間降水量", src: 気,
      top: ["高知", "宮崎", "石川"], bottom: ["長野"],
      note: "最少は長野(松本盆地は年1000mm未満)" },
    { id: "forest", emoji: "🌲", title: "森林率", src: "林野庁",
      top: ["高知", "岐阜", "長野", "島根"], bottom: ["千葉", "茨城", "大阪"],
      note: "高知は面積の8割超が森林。最下位は大阪" },
    { id: "coast", emoji: "🏖️", title: "海岸線の長さ", src: "国土交通省 海岸統計",
      top: ["北海道", "長崎", "鹿児島", "沖縄", "愛媛"],
      bottom: ["富山", "山形", [...INLAND8]],
      note: "海のない8県は0kmで同率最下位" },
    { id: "islands", emoji: "🏝️", title: "島の数", src: "国土地理院",
      top: ["長崎", "北海道", "鹿児島", "岩手", "沖縄"],
      bottom: [[...INLAND8]], note: "内陸8県は島0で同率最下位" },
    { id: "peak", emoji: "🏔️", title: "県の最高峰の高さ", src: "国土地理院",
      top: [["山梨", "静岡"], ["長野", "岐阜"], "富山", "石川", ["栃木", "群馬"]],
      bottom: ["大阪", "沖縄", "千葉"],
      note: "富士山(山梨・静岡)、奥穂高岳(長野・岐阜)、日光白根山(栃木・群馬)は県境の山で同率。千葉の最高峰は408mで全国最下位" },
    { id: "onsen", emoji: "♨️", title: "温泉の源泉数", src: "環境省 温泉利用状況",
      top: ["大分", "鹿児島", "静岡", "北海道", "熊本"], bottom: ["埼玉", "大阪", "沖縄"] },
    { id: "airport", emoji: "✈️", title: "空港の数", src: "国土交通省",
      top: ["北海道", "沖縄", "鹿児島", "東京", "長崎"],
      bottom: [["群馬", "栃木", "埼玉", "神奈川", "山梨", "岐阜", "三重", "京都", "奈良", "滋賀"]],
      note: "空港のない10県は同率最下位" },

    // ===== 農業 (35) =====
    { id: "rice", emoji: "🌾", title: "米の収穫量", src: 農,
      top: ["新潟", "北海道", "秋田", "山形", "宮城", "福島", "茨城", "栃木", "千葉", "青森"],
      bottom: ["山梨", "大阪", "神奈川", "沖縄", "東京"] },
    { id: "apple", emoji: "🍎", title: "りんごの収穫量", src: 農,
      top: ["青森", "長野", "岩手", "山形", "福島", "秋田"],
      bottom: ["宮崎", "鹿児島", "沖縄"], bias: { A: 0.35, B: 0.15, D: -0.4 } },
    { id: "mikan", emoji: "🍊", title: "みかんの収穫量", src: 農,
      top: ["和歌山", "愛媛", "静岡", "熊本", "長崎", "佐賀"],
      bottom: ["秋田", "青森", "北海道"], bias: { D: 0.3, C: 0.2, A: -0.4 } },
    { id: "grape", emoji: "🍇", title: "ぶどうの収穫量", src: 農,
      top: ["山梨", "長野", "山形", "岡山", "福岡", "北海道"], bottom: ["沖縄"] },
    { id: "peach", emoji: "🍑", title: "ももの収穫量", src: 農,
      top: ["山梨", "福島", "長野", "山形", "和歌山"], bottom: ["沖縄"], bias: { B: 0.2 } },
    { id: "pear", emoji: "🍐", title: "なしの収穫量", src: 農,
      top: ["千葉", "茨城", "栃木", "福島", "長野"], bottom: [], bias: { A: 0.25 } },
    { id: "strawberry", emoji: "🍓", title: "いちごの収穫量", src: 農,
      top: ["栃木", "福岡", "熊本", "愛知", "長崎"], bottom: [],
      note: "「とちおとめ」の栃木が半世紀以上1位" },
    { id: "melon", emoji: "🍈", title: "メロンの収穫量", src: 農,
      top: ["茨城", "熊本", "北海道", "山形", "青森"], bottom: [],
      note: "夕張のイメージが強いが1位は茨城" },
    { id: "watermelon", emoji: "🍉", title: "すいかの収穫量", src: 農,
      top: ["熊本", "千葉", "山形", "新潟", "鳥取"], bottom: [] },
    { id: "cabbage", emoji: "🥬", title: "キャベツの収穫量", src: 農,
      top: ["群馬", "愛知", "千葉", "茨城", "鹿児島"], bottom: [] },
    { id: "lettuce", emoji: "🥗", title: "レタスの収穫量", src: 農,
      top: ["長野", "茨城", "群馬", "長崎", "兵庫"], bottom: [],
      note: "高原レタスの長野が全国の3分の1を生産" },
    { id: "hakusai", emoji: "🍲", title: "はくさいの収穫量", src: 農,
      top: ["茨城", "長野"], bottom: [], note: "茨城と長野の2県で全国の半分以上" },
    { id: "tomato", emoji: "🍅", title: "トマトの収穫量", src: 農,
      top: ["熊本", "北海道", "愛知", "茨城", "千葉"], bottom: [] },
    { id: "cucumber", emoji: "🥒", title: "きゅうりの収穫量", src: 農,
      top: ["宮崎", "群馬", "埼玉", "福島", "千葉"], bottom: [] },
    { id: "pepper", emoji: "🫑", title: "ピーマンの収穫量", src: 農,
      top: ["茨城", "宮崎", "鹿児島", "高知", "岩手"], bottom: [] },
    { id: "eggplant", emoji: "🍆", title: "なすの収穫量", src: 農,
      top: ["高知", "熊本", "群馬", "茨城", "福岡"], bottom: [] },
    { id: "negi", emoji: "🧅", title: "ねぎの収穫量", src: 農,
      top: ["千葉", "埼玉", "茨城", "北海道", "群馬"], bottom: [], bias: { A: 0.3 } },
    { id: "onion", emoji: "🧅", title: "たまねぎの収穫量", src: 農,
      top: ["北海道", "佐賀", "兵庫", "長崎", "愛知"], bottom: [],
      note: "北海道が6割、2位は佐賀、3位は淡路島の兵庫" },
    { id: "potato", emoji: "🥔", title: "じゃがいもの収穫量", src: 農,
      top: ["北海道", "鹿児島", "長崎", "茨城", "千葉"], bottom: [],
      note: "北海道だけで全国の約8割" },
    { id: "sweetpotato", emoji: "🍠", title: "さつまいもの収穫量", src: 農,
      top: ["鹿児島", "茨城", "千葉", "宮崎", "徳島"], bottom: [], bias: { D: 0.2, A: -0.1 } },
    { id: "daikon", emoji: "🥕", title: "だいこんの収穫量", src: 農,
      top: ["千葉", "北海道", "青森", "鹿児島", "神奈川"], bottom: [] },
    { id: "carrot", emoji: "🥕", title: "にんじんの収穫量", src: 農,
      top: ["北海道", "千葉", "徳島", "青森", "長崎"], bottom: [] },
    { id: "spinach", emoji: "🥬", title: "ほうれんそうの収穫量", src: 農,
      top: ["埼玉", "群馬", "千葉", "茨城", "宮崎"], bottom: [], bias: { A: 0.25 } },
    { id: "tea", emoji: "🍵", title: "お茶(荒茶)の生産量", src: 農,
      top: ["鹿児島", "静岡", "三重", "宮崎", "京都"], bottom: [],
      note: "長年1位の静岡を2024年に鹿児島が逆転" },
    { id: "wheat", emoji: "🌾", title: "小麦の収穫量", src: 農,
      top: ["北海道", "福岡", "佐賀", "愛知", "三重"], bottom: [],
      note: "北海道が6割。2位が福岡なのはうどん文化圏の意外な事実" },
    { id: "peanut", emoji: "🥜", title: "落花生の収穫量", src: 農,
      top: ["千葉", "茨城"], bottom: [], note: "千葉だけで全国の約8割" },
    { id: "ume", emoji: "🌸", title: "うめの収穫量", src: 農,
      top: ["和歌山", "群馬"], bottom: [],
      note: "南高梅の和歌山が6割。2位が群馬(白加賀)は意外" },
    { id: "kaki", emoji: "🟠", title: "かき(柿)の収穫量", src: 農,
      top: ["和歌山", "奈良", "福岡", "岐阜", "愛知"], bottom: [] },
    { id: "kuri", emoji: "🌰", title: "くりの収穫量", src: 農,
      top: ["茨城", "熊本", "愛媛", "岐阜"], bottom: [], note: "丹波栗のイメージに反して1位は茨城" },
    { id: "garlic", emoji: "🧄", title: "にんにくの収穫量", src: 農,
      top: ["青森"], bottom: [], note: "青森(田子町など)だけで全国の約7割" },
    { id: "lemon", emoji: "🍋", title: "レモンの収穫量", src: 農,
      top: ["広島", "愛媛", "和歌山"], bottom: [], bias: { C: 0.2, D: 0.2, A: -0.3 } },
    { id: "kiwi", emoji: "🥝", title: "キウイの収穫量", src: 農,
      top: ["愛媛", "福岡", "和歌山"], bottom: [], bias: { D: 0.2, C: 0.15, A: -0.2 } },
    { id: "mango", emoji: "🥭", title: "マンゴーの収穫量", src: 農,
      top: ["沖縄", "宮崎", "鹿児島"], bottom: [], bias: { D: 0.2, A: -0.4, B: -0.2 },
      note: "宮崎のイメージが強いが収穫量1位は沖縄" },
    { id: "pineapple", emoji: "🍍", title: "パイナップルの収穫量", src: 農,
      top: ["沖縄"], bottom: [["青森", "岩手", "宮城", "秋田", "山形", "福島", "茨城", "栃木", "群馬", "埼玉", "千葉", "東京", "神奈川", "新潟", "富山", "石川", "福井", "山梨", "長野", "岐阜", "静岡", "愛知", "三重", "滋賀", "京都", "大阪", "兵庫", "奈良", "和歌山", "鳥取", "島根", "岡山", "広島", "山口", "徳島", "香川", "愛媛", "高知", "福岡", "佐賀", "長崎", "熊本", "大分", "宮崎", "鹿児島", "北海道"]],
      note: "国産パインは事実上沖縄のみ。他46道府県は0で同率——引き分け必至の危険なお題" },
    { id: "cherry", emoji: "🍒", title: "さくらんぼの収穫量", src: 農,
      top: ["山形", "北海道", "山梨"], bottom: [], note: "山形だけで全国の7割超" },

    // ===== 畜産・水産 (11) =====
    { id: "milk", emoji: "🥛", title: "生乳の生産量", src: "農林水産省 牛乳乳製品統計",
      top: ["北海道", "栃木", "熊本", "岩手", "群馬"], bottom: ["和歌山", "奈良", "沖縄"],
      note: "北海道が過半。2位が栃木なのは意外な定番" },
    { id: "beefcattle", emoji: "🐂", title: "肉用牛の飼養頭数", src: "農林水産省 畜産統計",
      top: ["鹿児島", "北海道", "宮崎", "熊本", "岩手"], bottom: [], bias: { D: 0.2 } },
    { id: "pig", emoji: "🐖", title: "豚の飼養頭数", src: "農林水産省 畜産統計",
      top: ["鹿児島", "宮崎", "北海道", "群馬", "千葉"], bottom: [] },
    { id: "broiler", emoji: "🐔", title: "ブロイラーの飼養羽数", src: "農林水産省 畜産統計",
      top: ["鹿児島", "宮崎", "岩手"], bottom: [], note: "南九州2県+岩手で全国の半分" },
    { id: "egg", emoji: "🥚", title: "鶏卵の生産量", src: "農林水産省 畜産統計",
      top: ["茨城", "鹿児島", "広島", "千葉", "愛知"], bottom: [], note: "卵の1位は茨城" },
    { id: "fishery", emoji: "🐟", title: "漁獲量", src: "農林水産省 海面漁業生産統計",
      top: ["北海道", "茨城", "長崎", "静岡", "宮城", "三重"],
      bottom: [[...INLAND8]], note: "海のない8県は0で同率最下位" },
    { id: "oyster", emoji: "🦪", title: "かきの養殖生産量", src: "農林水産省 漁業・養殖業生産統計",
      top: ["広島", "宮城", "岡山"], bottom: [[...INLAND8]],
      note: "広島だけで6割。内陸8県は0で同率" },
    { id: "nori", emoji: "🍙", title: "のりの養殖生産量", src: "農林水産省 漁業・養殖業生産統計",
      top: ["佐賀", "兵庫", "福岡", "熊本"], bottom: [[...INLAND8]] },
    { id: "hotate", emoji: "🐚", title: "ほたての生産量", src: "農林水産省 漁業・養殖業生産統計",
      top: ["北海道", "青森"], bottom: [[...INLAND8]],
      note: "北海道と青森でほぼ100%" },
    { id: "unagi", emoji: "🍱", title: "うなぎの養殖生産量", src: "農林水産省 内水面養殖業統計",
      top: ["鹿児島", "愛知", "宮崎", "静岡"], bottom: [], bias: { D: 0.15 } },
    { id: "pearl", emoji: "🫧", title: "真珠の生産量", src: "農林水産省 漁業・養殖業生産統計",
      top: ["愛媛", "長崎", "三重"], bottom: [[...INLAND8]],
      note: "御木本の三重を抑えて1位は愛媛(宇和海)" },

    // ===== 消費・食文化 (11) =====
    { id: "gyoza", emoji: "🥟", title: "餃子の消費額", src: 家,
      top: ["栃木", "静岡", "宮崎", "鹿児島", "京都"], bottom: [],
      note: "宇都宮・浜松・宮崎の三つ巴が毎年入れ替わる" },
    { id: "ramen", emoji: "🍜", title: "ラーメン(外食)の支出額", src: 家,
      top: ["山形", "新潟", "栃木"], bottom: [], note: "山形市は中華そば消費の常連王者" },
    { id: "beefbuy", emoji: "🥩", title: "牛肉の消費額", src: 家,
      top: ["京都", "奈良", "和歌山", "大阪", "兵庫"], bottom: [], bias: { C: 0.35, D: 0.15, A: -0.35 },
      note: "牛肉文化は西日本、豚肉文化は東日本という定番の東西対決" },
    { id: "miso", emoji: "🍲", title: "みその消費額", src: 家,
      top: ["長野", "新潟", "秋田"], bottom: [], note: "信州みその長野が王者" },
    { id: "curry", emoji: "🍛", title: "カレールウの消費額", src: 家,
      top: ["鳥取", "青森"], bottom: [], note: "カレールウ消費1位の常連はなぜか鳥取" },
    { id: "natto", emoji: "🫘", title: "納豆の消費額", src: 家,
      top: ["福島", "茨城", "群馬", "山形"], bottom: [], bias: { A: 0.35, C: -0.3 },
      note: "水戸の茨城を抑えて福島が1位の年が多い" },
    { id: "sakeconsume", emoji: "🍶", title: "清酒の消費量", src: "国税庁 統計",
      top: ["新潟", "秋田", "山形"], bottom: [], bias: { A: 0.2, B: 0.15 } },
    { id: "pan", emoji: "🍞", title: "パンの消費額", src: 家,
      top: ["京都", "兵庫", "岡山", "大阪"], bottom: [], bias: { C: 0.3, A: -0.2 },
      note: "パン王国は関西。神戸ではなく京都が1位の年が多い" },
    { id: "coffee", emoji: "☕", title: "コーヒーの消費量", src: 家,
      top: ["鳥取", "京都"], bottom: [],
      note: "「スタバはないけど日本一のすなば(砂場)はある」の鳥取が実は消費量1位級" },
    { id: "ice", emoji: "🍦", title: "アイスクリームの消費額", src: 家,
      top: ["石川", "富山"], bottom: [], note: "寒い北陸・金沢が1位という意外な定番" },
    { id: "greentea", emoji: "🍵", title: "緑茶の消費額", src: 家,
      top: ["静岡", "鹿児島"], bottom: [] },

    // ===== 施設・インフラ (12) =====
    { id: "shrine", emoji: "⛩️", title: "神社の数", src: "文化庁 宗教年鑑",
      top: ["新潟", "兵庫", "福岡", "愛知", "岐阜"], bottom: ["沖縄"],
      note: "1位は意外にも新潟。沖縄は神社文化が薄く最下位" },
    { id: "temple", emoji: "🛕", title: "寺院の数", src: "文化庁 宗教年鑑",
      top: ["愛知", "大阪", "兵庫", "滋賀", "京都"], bottom: ["高知", "宮崎", "沖縄"],
      note: "京都・奈良ではなく愛知が1位" },
    { id: "kokuho", emoji: "📜", title: "国宝の件数", src: "文化庁",
      top: ["東京", "京都", "奈良", "滋賀", "大阪"], bottom: ["徳島", "宮崎"],
      note: "博物館が集まる東京が1位。4位に滋賀が入るのが通好み" },
    { id: "ski", emoji: "🎿", title: "スキー場の数", src: "観光庁資料ほか",
      top: ["長野", "新潟", "北海道", "群馬", "岐阜"],
      bottom: ["香川", "佐賀", "長崎", "沖縄"], bias: { B: 0.25, A: 0.1, D: -0.3 } },
    { id: "michinoeki", emoji: "🛣️", title: "道の駅の数", src: "国土交通省",
      top: ["北海道", "岐阜", "長野"], bottom: ["神奈川", "東京"],
      note: "東京の道の駅は八王子の1つだけで最下位" },
    { id: "shinkansen", emoji: "🚄", title: "新幹線の駅の数", src: "国土交通省",
      top: ["新潟", "岩手"],
      bottom: [["茨城", "千葉", "山梨", "三重", "和歌山", "奈良", "鳥取", "島根", "徳島", "香川", "愛媛", "高知", "大分", "宮崎", "沖縄"]],
      note: "新幹線の駅がない15県は同率最下位。東京隣接の千葉・茨城が入るのが面白いところ" },
    { id: "conbini", emoji: "🏪", title: "コンビニの店舗数", src: "経済産業省 商業動態統計ほか",
      top: ["東京", "大阪", "神奈川", "愛知"], bottom: ["島根", "鳥取"] },
    { id: "post", emoji: "📮", title: "郵便局の数", src: "日本郵政",
      top: ["北海道", "東京"], bottom: [], note: "広い北海道が1位" },
    { id: "castle", emoji: "🏯", title: "現存天守の数", src: "文化庁",
      top: ["愛媛", ["青森", "長野", "福井", "愛知", "滋賀", "兵庫", "島根", "岡山", "香川", "高知"]],
      bottom: [["岩手", "宮城", "秋田", "山形", "福島", "茨城", "栃木", "群馬", "埼玉", "千葉", "東京", "神奈川", "新潟", "富山", "石川", "山梨", "岐阜", "静岡", "三重", "京都", "大阪", "奈良", "和歌山", "鳥取", "広島", "山口", "徳島", "福岡", "佐賀", "長崎", "熊本", "大分", "宮崎", "鹿児島", "北海道", "沖縄"]],
      note: "現存12天守のうち松山城・宇和島城の2つを持つ愛媛が単独1位。1城の10県、0城の36道府県はそれぞれ同率" },
    { id: "sakagura", emoji: "🍶", title: "日本酒の蔵元数", src: "国税庁",
      top: ["新潟", "長野", "兵庫", "福島"], bottom: [], bias: { B: 0.2, A: 0.1 } },
    { id: "winery", emoji: "🍷", title: "ワイナリーの数", src: "国税庁",
      top: ["山梨", "長野", "北海道"], bottom: [], note: "山梨だけで全国の3分の1" },
    { id: "univ", emoji: "🎓", title: "大学の数", src: "文部科学省",
      top: ["東京", "大阪", "愛知"], bottom: [], bias: { A: 0.1, C: 0.1 } },

    // ===== 社会・暮らし (12) =====
    { id: "car", emoji: "🚗", title: "1世帯あたりの自動車保有台数", src: "自動車検査登録情報協会",
      top: ["福井", "富山", "山形", "群馬", "栃木", "茨城", "長野"],
      bottom: ["兵庫", "京都", "神奈川", "大阪", "東京"] },
    { id: "lifespan", emoji: "🌸", title: "平均寿命の長さ", src: "厚生労働省 都道府県別生命表",
      top: ["長野", "滋賀", "福井", "奈良", "京都", "熊本"],
      bottom: ["栃木", "茨城", "岩手", "秋田", "青森"] },
    { id: "aging", emoji: "👴", title: "高齢化率", src: "総務省 人口推計",
      top: ["秋田", "高知", "山口"], bottom: ["愛知", "東京", "沖縄"],
      note: "最も「若い」県は沖縄" },
    { id: "birthrate", emoji: "👶", title: "出生率", src: "厚生労働省 人口動態統計",
      top: ["沖縄"], bottom: ["東京"],
      note: "沖縄が不動の1位、東京が最下位という両極" },
    { id: "popgrowth", emoji: "📈", title: "人口増減率(増えている順)", src: "総務省 人口推計",
      top: ["東京"], bottom: ["青森", "秋田"],
      note: "秋田は減少率ワーストの常連" },
    { id: "foreigners", emoji: "🌏", title: "在留外国人の数", src: "出入国在留管理庁",
      top: ["東京", "愛知", "大阪", "神奈川", "埼玉"], bottom: ["秋田"] },
    { id: "daytimepop", emoji: "🚉", title: "昼夜間人口比率", src: "総務省 国勢調査",
      top: ["東京", "大阪", "愛知"], bottom: ["千葉", "神奈川", "奈良", "埼玉"],
      note: "埼玉は昼間に人口が1割減る「眠る県」で最下位" },
    { id: "mochiie", emoji: "🏠", title: "持ち家率", src: "総務省 住宅・土地統計",
      top: ["富山", "秋田", "山形", "福井"], bottom: ["沖縄", "東京"],
      note: "富山の持ち家率は8割、東京は5割未満" },
    { id: "sansedai", emoji: "👨‍👩‍👧‍👦", title: "三世代同居率", src: "総務省 国勢調査",
      top: ["山形", "福井", "新潟"], bottom: ["東京"] },
    { id: "tomobataraki", emoji: "💼", title: "共働き率", src: "総務省 国勢調査",
      top: ["福井", "山形", "富山", "島根"], bottom: ["兵庫", "大阪", "奈良"],
      note: "北陸は共働き王国。最下位は奈良" },
    { id: "kei", emoji: "🚙", title: "軽自動車の比率", src: "全国軽自動車協会連合会",
      top: ["高知", "長崎", "沖縄"], bottom: ["神奈川", "東京"] },
    { id: "income", emoji: "💰", title: "平均賃金", src: "厚生労働省 賃金構造基本統計",
      top: ["東京", "神奈川", "大阪", "愛知"], bottom: ["沖縄"] },

    // ===== 健康・教育 (7) =====
    { id: "beds", emoji: "🏥", title: "人口あたりの病床数", src: 厚,
      top: ["高知", "鹿児島"], bottom: ["埼玉", "神奈川"],
      note: "高知は人口あたり病床数が神奈川の約3倍" },
    { id: "doctors", emoji: "🩺", title: "人口あたりの医師数", src: 厚,
      top: ["徳島", "京都"], bottom: ["埼玉"],
      note: "医学部の歴史が長い徳島・京都が上位、最下位は埼玉" },
    { id: "vege", emoji: "🥦", title: "野菜の摂取量", src: "厚生労働省 国民健康・栄養調査",
      top: ["長野"], bottom: [], note: "長寿1位・長野の源泉とされる野菜摂取量" },
    { id: "obesity", emoji: "⚖️", title: "肥満率", src: "厚生労働省 国民健康・栄養調査",
      top: ["沖縄", "青森"], bottom: [],
      note: "長寿の島のイメージに反して沖縄は肥満率トップ級" },
    { id: "gakuryoku", emoji: "📚", title: "全国学力テストの成績", src: "文部科学省",
      top: ["石川", "福井", "秋田"], bottom: [],
      note: "北陸と秋田が不動のトップ集団" },
    { id: "tairyoku", emoji: "🏃", title: "全国体力テストの成績", src: "スポーツ庁",
      top: ["福井"], bottom: [], note: "学力も体力も福井が常連1位" },
    { id: "suimin", emoji: "😴", title: "睡眠時間の長さ", src: "総務省 社会生活基本調査",
      top: ["秋田", "青森"], bottom: ["埼玉", "神奈川"],
      note: "通勤が長い首都圏ベッドタウンは睡眠最下位" },

    // ===== 産業 (7) =====
    { id: "gdp", emoji: "🏦", title: "県内総生産", src: "内閣府 県民経済計算",
      top: ["東京", "大阪", "愛知", "神奈川"], bottom: ["鳥取"] },
    { id: "manufacturing", emoji: "🏭", title: "製造品出荷額", src: "経済産業省 工業統計",
      top: ["愛知", "神奈川", "静岡", "大阪", "兵庫"], bottom: [],
      note: "トヨタの愛知が40年以上不動の1位" },
    { id: "agrioutput", emoji: "🚜", title: "農業産出額", src: "農林水産省",
      top: ["北海道", "鹿児島", "茨城", "千葉", "宮崎"], bottom: ["東京", "大阪"] },
    { id: "minwage", emoji: "🪙", title: "最低賃金", src: "厚生労働省",
      top: ["東京", "神奈川", "大阪"], bottom: ["岩手"] },
    { id: "megane", emoji: "👓", title: "眼鏡フレームの出荷額", src: "経済産業省 工業統計",
      top: ["福井"], bottom: [],
      note: "鯖江の福井が国産フレームの9割超を生産" },
    { id: "towel", emoji: "🧺", title: "タオルの生産量", src: "経済産業省 工業統計",
      top: ["愛媛", "大阪"], bottom: [],
      note: "今治の愛媛と泉州の大阪で国産タオルのほぼ全て" },
    { id: "ama", emoji: "🤿", title: "海女の人数", src: "海の博物館調査ほか",
      top: ["三重"], bottom: [[...INLAND8]],
      note: "三重(鳥羽・志摩)だけで全国の半分。内陸8県は0で同率" },
  ];

  // --- 順位の組み立て(同率グループ対応・決定的) --------------------------
  function hash01(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
    return (h >>> 0) / 4294967296;
  }
  const flat = (units) => units.flatMap((u) => (Array.isArray(u) ? u : [u]));

  function buildUnits(t) {
    const fixed = flat(t.top).concat(flat(t.bottom));
    for (const n of fixed) if (!(n in BLOCK_OF)) throw new Error(`${t.id}: 未知の県名 ${n}`);
    if (new Set(fixed).size !== fixed.length) throw new Error(`${t.id}: top/bottomに重複`);
    const fixedSet = new Set(fixed);
    const rest = ALL_PREFS.filter((n) => !fixedSet.has(n));
    const bias = t.bias || {};
    rest.sort((a, b) =>
      (bias[BLOCK_OF[b]] || 0) + hash01(t.id + b) - ((bias[BLOCK_OF[a]] || 0) + hash01(t.id + a)));
    const units = [...t.top, ...rest, ...t.bottom];
    if (flat(units).length !== 47) throw new Error(`${t.id}: 47件の順列になっていない`);
    return units;
  }

  function regionHint(ranks) {
    let best = null, bestMean = Infinity;
    for (const b of ["A", "B", "C", "D"]) {
      const mean = BLOCKS[b].reduce((s, n) => s + ranks[n], 0) / BLOCKS[b].length;
      if (mean < bestMean) { bestMean = mean; best = b; }
    }
    return bestMean <= 20 ? best : null;
  }

  const TOPICS = TOPICS_RAW.map((t) => {
    const units = buildUnits(t);
    const ranks = {};   // 同率は同じ順位(競技ランキング: 1,2,2,4…)
    let pos = 1;
    for (const u of units) {
      const group = Array.isArray(u) ? u : [u];
      for (const n of group) ranks[n] = pos;
      pos += group.length;
    }
    const first = Array.isArray(units[0]) ? units[0] : [units[0]];
    return {
      id: t.id, emoji: t.emoji, title: t.title, src: t.src, note: t.note || null,
      ranks, units,
      top1: first.join("・"),
      curatedTop: flat(t.top).length, curatedBottom: flat(t.bottom).length,
      bottomLabel: t.bottom.length
        ? (Array.isArray(t.bottom[t.bottom.length - 1])
            ? `${t.bottom[t.bottom.length - 1].length}県が同率`
            : t.bottom[t.bottom.length - 1])
        : null,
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
    `お題${TOPICS.length}題。上位・下位・同率は公開統計参考、中位は開発用の暫定順位です。`;
})(globalThis);
