// 大会の全参加者の実績（data/tournament-results.json）の形と、集計
// 勝率は、引き分けを除く 勝ち / (勝ち + 負け)。並べるときは、試合数が少ないものが上に来ないように、全体の平均に寄せる
import { isMegaStone } from './data.js';

// ---------- 保存の形 ----------

// 大会ごとに、参加者1人を [順位, 勝ち, 負け, 6体の番号] で持つ。番号は keys（[id, 持ち物] の一覧）の位置。
// 参加者は順位の順に並べる
export function encodeResults({ source, regulation, tournaments }) {
  const keys = [];
  const index = new Map();
  const keyOf = ([id, item]) => {
    const k = `${id}|${item}`;
    if (!index.has(k)) index.set(k, keys.push([id, item]) - 1);
    return index.get(k);
  };
  const order = (a, b) => a.placing - b.placing || b.wins - a.wins || a.losses - b.losses || JSON.stringify(a.team).localeCompare(JSON.stringify(b.team));
  const out = tournaments.map(({ name, date, players, url, entries }) => ({
    name, date, players, url, entries: entries.slice().sort(order).map((e) => [e.placing, e.wins, e.losses, ...e.team.map(keyOf)]),
  }));
  return { source, regulation, keys, tournaments: out };
}

export function decodeResults(data) {
  return {
    ...data,
    tournaments: (data?.tournaments ?? []).map((t) => ({
      ...t,
      entries: t.entries.map(([placing, wins, losses, ...team]) => ({ placing, wins, losses, team: team.map((i) => data.keys[i]) })),
    })),
  };
}

// ---------- 集計 ----------

// 平均に寄せる強さ（この試合数ぶんの平均の成績を足す）
const PRIOR_GAMES = 100;
// 同じ6体は使う人が少ないので、弱くする
const PRIOR_GAMES_SIX = 30;
// 表に出すのに必要な構築の数（構築がこの数より少ないときは、割合で下げる）
const FULL_SAMPLE = 1500;
const MIN_USE = { pokemon: 60, mega: 30, 2: 40, 3: 25, 6: 5 };

export const minUse = (kind, total) => Math.max(2, Math.ceil(MIN_USE[kind] * Math.min(1, total / FULL_SAMPLE)));

/**
 * 集計の元にする構築の一覧と、全体の平均
 * @returns { entries, base: 平均勝率, tournaments: 大会の数, from, to, regulation }
 */
export function summarize(db, data) {
  const list = decodeResults(data).tournaments;
  // 図鑑にない種族が入った構築は、数えない
  const entries = list.flatMap((t) => t.entries).filter((e) => e.team.every(([id]) => db.dex[id]));
  const wins = entries.reduce((a, e) => a + e.wins, 0);
  const games = entries.reduce((a, e) => a + e.wins + e.losses, 0);
  const dates = list.map((t) => t.date.slice(0, 10)).sort();
  return { entries, base: games ? wins / games : 0, tournaments: list.length, from: dates[0], to: dates.at(-1), regulation: data?.regulation };
}

// entries を keysOf のキーごとにまとめる（1つの構築は、同じキーに1回だけ数える）
function tally(entries, keysOf) {
  const map = new Map();
  for (const e of entries) {
    for (const key of new Set(keysOf(e))) {
      let s = map.get(key);
      if (!s) map.set(key, (s = { key, n: 0, wins: 0, games: 0, top: 0 }));
      s.n++;
      s.wins += e.wins;
      s.games += e.wins + e.losses;
      if (e.placing >= 1 && e.placing <= 8) s.top++;
    }
  }
  return [...map.values()];
}

const finish = (s, base, prior) => ({ ...s, rate: s.games ? s.wins / s.games : 0, adjusted: (s.wins + base * prior) / (s.games + prior), topRate: s.top / s.n });

export const byRate = (a, b) => b.adjusted - a.adjusted || b.n - a.n;
export const byUse = (a, b) => b.n - a.n || b.adjusted - a.adjusted;

// ポケモンごと。メガストーンを持つものは、持ち物ごとに分ける（stone がメガストーンの名前）
export function pokemonStats(db, { entries, base }) {
  const rows = tally(entries, (e) => e.team.map(([id, item]) => (isMegaStone(db, id, item) ? `${id}|${item}` : id)));
  return rows
    .map((s) => {
      const [id, stone = null] = s.key.split('|');
      return { ...finish(s, base, PRIOR_GAMES), id, stone };
    })
    .filter((s) => s.n >= minUse(s.stone ? 'mega' : 'pokemon', entries.length))
    .sort(byRate);
}

// size 個の組み合わせ
function choose(list, size, from = 0) {
  if (!size) return [[]];
  const out = [];
  for (let i = from; i <= list.length - size; i++) for (const rest of choose(list, size - 1, i + 1)) out.push([list[i], ...rest]);
  return out;
}

// 2体・3体・同じ6体の組み合わせ（持ち物は分けない）。include を渡すと、そのポケモンを含むものだけ
export function comboStats({ entries, base }, size, { include = null } = {}) {
  const rows = tally(entries, (e) => choose(e.team.map(([id]) => id).sort(), size).map((c) => c.join('+')));
  const min = minUse(size, entries.length);
  return rows
    .filter((s) => s.n >= min)
    .map((s) => ({ ...finish(s, base, size === 6 ? PRIOR_GAMES_SIX : PRIOR_GAMES), ids: s.key.split('+') }))
    .filter((s) => !include || s.ids.includes(include))
    .sort(byRate);
}
