// 実際の大会の上位の構築（data/tournament-teams.json）を、相手の構築にする
import { canMega, usageOf } from './data.js';
import { spreadFor } from './team.js';

// 大会の構築に使う重みの割合（残りは、使用率から作る構築）
const SHARE = 0.7;
// まとめたあとの構築がこれより少なければ、数に応じて割合を減らす
const FULL_SHARE_TEAMS = 40;
// 新しさの重みが半分になる日数
const HALF_LIFE_DAYS = 14;
// 6 体のうち、これだけ同じなら、同じ中心の構築とみなす
const SAME_CORE = 5;

export const tournamentShare = (clusters) => SHARE * Math.min(1, clusters / FULL_SHARE_TEAMS);

// 大会の 1 体を、相手の型にする（能力ポイントは公開されないので、使用率の配分を当てる）
export function toMember(db, m) {
  const moves = m.moves.filter(Boolean);
  const { nature, sp } = spreadFor(db, m.id, moves, m.item, m.nature);
  const ability = m.ability || usageOf(db, m.id).abilities[0]?.[0] || db.dex[m.id].abilities[0];
  return { id: m.id, item: m.item, ability, nature, moves: [...moves, '', '', '', ''].slice(0, 4), sp };
}

/**
 * 構築の参考になる解説（data/articles.json）。今の規定のもので、中心が同じ（SAME_CORE 体以上が同じ）ものだけ
 * @returns [{ ...article, same: 6 体のうち同じポケモンの数 }]
 */
export function articlesFor(data, regulation, team) {
  const ids = new Set(team.map((m) => m.id));
  return (data?.articles ?? [])
    .filter((a) => a.regulation === regulation)
    .map((a) => ({ ...a, same: a.team.filter((id) => ids.has(id)).length }))
    .filter((a) => a.same >= SAME_CORE);
}

// このルールの db で使える構築か（図鑑が新しくなって、ない名前が出ることがある）
const usableTeam = (db, team) =>
  team.length === 6 && team.every((m) => db.dex[m.id] && m.moves.every((x) => !x || db.moves[x]) && (!db.megaRule || canMega(db, m.id)));

/**
 * 大会の構築を、相手の構築にする。重みは、順位・大会の人数・新しさ。
 * 中心が同じ構築はまとめて、数が増えても重みは増えにくくする（合計が、最大の重みと合計の相乗平均になるように）
 * 大会の構築は、メガストーンを 2 つ持つなど、こちらの規則に合わないこともあるが、そのまま使う
 * @returns { opponents: [{ team, weight, from: 'tournament' }], info: { regulation, tournaments, from, to } }
 */
export function tournamentOpponents(db, data, { limit = Infinity } = {}) {
  const list = data?.tournaments ?? [];
  const newest = Math.max(...list.map((t) => Date.parse(t.date)));
  const entries = [];
  for (const t of list) {
    const recency = 0.5 ** ((newest - Date.parse(t.date)) / 86400e3 / HALF_LIFE_DAYS);
    for (const x of t.teams) {
      if (!usableTeam(db, x.team)) continue;
      entries.push({ x, date: t.date, url: t.url, weight: (Math.sqrt(t.players) / Math.sqrt(x.placing)) * recency });
    }
  }
  // 重みの大きい順に、中心が同じものをまとめる
  entries.sort((a, b) => b.weight - a.weight);
  const clusters = [];
  for (const e of entries) {
    const ids = new Set(e.x.team.map((m) => m.id));
    const c = clusters.find((k) => [...ids].filter((id) => k.ids.has(id)).length >= SAME_CORE);
    if (c) c.list.push(e);
    else clusters.push({ ids, list: [e] });
  }
  for (const c of clusters) {
    const sum = c.list.reduce((a, e) => a + e.weight, 0);
    const factor = Math.sqrt(c.list[0].weight * sum) / sum;
    for (const e of c.list) e.weight *= factor;
  }
  const used = entries.sort((a, b) => b.weight - a.weight).slice(0, limit);
  if (!used.length) return { opponents: [], info: null };
  const dates = used.map((e) => e.date.slice(0, 10)).sort();
  return {
    opponents: used.map((e) => ({ team: e.x.team.map((m) => toMember(db, m)), weight: e.weight, from: 'tournament' })),
    info: { regulation: data.regulation, tournaments: new Set(used.map((e) => e.url)).size, from: dates[0], to: dates.at(-1) },
  };
}
