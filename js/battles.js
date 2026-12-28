// 公開リプレイの集計（data/battle-stats.json）を、画面で読む形にする
import { isMegaStone } from './data.js';

// 予想との差が、誤差のこの倍を超えたら「差がある」とみなす
const CLEAR = 2;
// 組ごとの差を、件数が少ないほど0に寄せる強さ（試合数）
const PAIR_PRIOR = 200;
// 6体と6体の差の合計を、勝率の見込みに直す倍率。学ぶ人と確かめる人を分けて測った傾き（0.059±0.020）
const TEAM_SLOPE = 0.06;

const cell = ([n, rate, expected, error]) => {
  const z = error ? (rate - expected) / error : 0;
  return { n, rate, expected, error, z, verdict: z > CLEAR ? 'good' : z < -CLEAR ? 'bad' : '' };
};
const split = (key) => { const [id, stone = null] = key.split('|'); return { key, id, stone }; };

/** ポケモンごとの一覧（試合数の多い順）。図鑑にない種族は除く */
export function battleRows(db, data) {
  return (data?.keys ?? [])
    .map((key, i) => ({ ...split(key), ...cell(data.mons[i].all), seen: data.mons[i].seen, lead: data.mons[i].lead }))
    .filter((r) => db.dex[r.id]);
}

/**
 * 1体の詳しい集計。ないときは null
 * @returns { mon, leads: [{ ids, ...勝率 }], vs: [{ key, id, stone, ...勝率 }]（有利がはっきりしている順） }
 */
export function battleDetail(db, data, key) {
  const mon = battleRows(db, data).find((r) => r.key === key);
  if (!mon) return null;
  const { leads, vs } = data.mons[data.keys.indexOf(key)];
  return {
    mon,
    leads: leads.map(([ids, ...c]) => ({ ids, ...cell(c) })).filter((l) => l.ids.every((id) => db.dex[id])),
    vs: vs.map(([i, ...c]) => ({ ...split(data.keys[i]), ...cell(c) })).filter((r) => db.dex[r.id]).sort((a, b) => b.z - a.z || b.n - a.n),
  };
}

/**
 * 構築の、実戦の数字から見た相性
 * @returns { edge: 環境全体への勝率の上乗せの見込み, known: 集計にある自分のポケモンの数,
 *   foes: [{ key, id, stone, use, edge, members: [{ id, stone, ...勝率 }] }]（苦手な順）, leads: [{ ids, ...勝率 }]（試合の多い順） }
 */
export function teamOutlook(db, data, team) {
  const mine = team.filter(Boolean).map((m) => (isMegaStone(db, m.id, m.item) ? `${m.id}|${m.item}` : m.id));
  const at = mine.map((k) => data.keys.indexOf(k)).filter((i) => i >= 0);
  const foes = new Map();
  for (const i of at) {
    for (const [j, ...c] of data.mons[i].vs) {
      if (mine.includes(data.keys[j]) || !db.dex[split(data.keys[j]).id]) continue;
      let f = foes.get(j);
      if (!f) foes.set(j, (f = { ...split(data.keys[j]), use: data.mons[j].use, edge: 0, members: [] }));
      const s = cell(c);
      f.edge += (TEAM_SLOPE * (s.rate - s.expected) * s.n) / (s.n + PAIR_PRIOR);
      f.members.push({ ...split(data.keys[i]), ...s });
    }
  }
  const list = [...foes.values()].sort((a, b) => a.edge - b.edge);
  // 同じ2体でも、ポケモンごとの集計で数える試合が少し違うので、多いほうを使う
  const ids = new Set(team.filter(Boolean).map((m) => m.id));
  const leads = new Map();
  for (const i of at) {
    for (const [pair, ...c] of data.mons[i].leads) {
      if (!pair.every((id) => ids.has(id))) continue;
      const k = pair.join('+');
      if (!(leads.get(k)?.n >= c[0])) leads.set(k, { ids: pair, ...cell(c) });
    }
  }
  return {
    edge: list.reduce((a, f) => a + f.use * f.edge, 0),
    known: at.length,
    foes: list,
    leads: [...leads.values()].sort((a, b) => b.n - a.n),
  };
}
