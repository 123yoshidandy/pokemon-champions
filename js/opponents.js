// 相手にする構築の群れ（使用率と「一緒に使われるポケモン」から、実際にありそうな構築を作る）
import { usageOf, isMegaStone } from './data.js';
import { defaultMember, memberWithItem, memberBattler, megaStoneShare, MEGA_ONLY_SHARE, TEAM_SIZE } from './team.js';
import { topMeta, rankWeight, fieldClash, fieldSetters, WEATHER_ABILITY } from './analysis.js';
import { rng } from './sim.js';
import { tournamentOpponents, tournamentShare } from './tournaments.js';

// 構築を作るときに使う、上位の範囲
const POOL = 80;

// 重みに比例して 1 つ選ぶ
function pick(r, items, weight) {
  const ws = items.map(weight);
  const sum = ws.reduce((a, b) => a + b, 0);
  if (sum <= 0) return items[Math.floor(r() * items.length)];
  let x = r() * sum;
  for (let i = 0; i < items.length; i++) if ((x -= ws[i]) <= 0) return items[i];
  return items.at(-1);
}

// 条件があるときだけ効く持ち物（フィールドのシード・天気を伸ばす石など）
const TERRAIN_ITEM = { 'Electric Seed': 'electric', 'Grassy Seed': 'grassy', 'Psychic Seed': 'psychic', 'Misty Seed': 'misty' };
const WEATHER_ROCK = { 'Heat Rock': 'sun', 'Damp Rock': 'rain', 'Smooth Rock': 'sand', 'Icy Rock': 'snow' };
const SCREENS = ['Reflect', 'Light Screen', 'Aurora Veil'];

// 持ち物が、構築の中で効くか（シードはそのフィールドを張る味方、石は自分の天気、ねんどは自分の壁、ルームサービスはトリックルーム）
export function itemFits(db, team, m) {
  if (TERRAIN_ITEM[m.item]) return fieldSetters(team.map((x) => memberBattler(db, x))).terrains.includes(TERRAIN_ITEM[m.item]);
  if (WEATHER_ROCK[m.item]) return WEATHER_ABILITY[memberBattler(db, m).ability] === WEATHER_ROCK[m.item];
  if (m.item === 'Light Clay') return m.moves.some((x) => SCREENS.includes(x));
  if (m.item === 'Room Service') return team.some((x) => x.moves.includes('Trick Room'));
  return true;
}

// 条件に合わない持ち物を、採用率 1% 以上の、合う別の持ち物に替える（替えられなければ、そのまま）
export function fixItems(db, team) {
  const out = team.slice();
  out.forEach((m, i) => {
    if (itemFits(db, out, m)) return;
    const taken = new Set(out.filter((_, k) => k !== i).map((x) => x.item));
    for (const [it, p] of usageOf(db, m.id).items) {
      if ((p ?? 0) < 1 || it === m.item || taken.has(it) || isMegaStone(db, m.id, it)) continue;
      const nm = memberWithItem(db, m.id, it);
      if (nm && itemFits(db, out.map((x, k) => (k === i ? nm : x)), nm)) {
        out[i] = nm;
        return;
      }
    }
  });
  return out;
}

// 構築に足せるか（同じ種族・天気とフィールドのぶつかり・メガの型でしか使われない種族のメガなし）
export function canAdd(db, team, member) {
  if (team.some((m) => db.dex[m.id].base === db.dex[member.id].base)) return false;
  if (fieldClash([...team, member].map((m) => memberBattler(db, m)))) return false;
  if (!db.megaRule && !isMegaStone(db, member.id, member.item) && megaStoneShare(db, member.id) >= MEGA_ONLY_SHARE) return false;
  return true;
}

/**
 * 相手の構築を n 個作る。同じ顔ぶれは 1 つにまとめる
 * @returns [{ team: member[6], weight }]（weight はメンバーの使用率の重みの平均）
 */
export function buildOpponents(db, { n = 60, seed = 1 } = {}) {
  const r = rng(seed);
  const pool = topMeta(db, POOL).filter((id) => db.usage[id]);
  const inPool = new Set(pool);
  const pos = (id) => db.rankOf.get(id)?.pos ?? POOL;
  const out = new Map();
  for (let tries = 0; out.size < n && tries < n * 20; tries++) {
    // 軸は、上位ほど選ばれやすく
    const core = pick(r, pool, (id) => 1 / pos(id));
    const team = [defaultMember(db, core)];
    if (!canAdd(db, [], team[0])) continue;
    while (team.length < TEAM_SIZE) {
      // いまのメンバーと一緒に使われるポケモンほど選ばれやすく（採用データの上位ほど重い）
      const score = new Map();
      for (const m of team) {
        usageOf(db, m.id).teammates.forEach((id, i) => {
          if (inPool.has(id)) score.set(id, (score.get(id) ?? 0) + (10 - i));
        });
      }
      const cands = [...score.keys()].filter((id) => !team.some((m) => m.id === id));
      const list = cands.length ? cands : pool.filter((id) => !team.some((m) => m.id === id));
      let added = false;
      for (let k = 0; k < 8 && !added; k++) {
        const id = pick(r, list, (x) => (score.get(x) ?? 1) ** 2 / Math.sqrt(pos(x)));
        const m = defaultMember(db, id, team);
        if (canAdd(db, team, m)) {
          team.push(m);
          added = true;
        }
      }
      if (!added) break;
    }
    if (team.length < TEAM_SIZE) continue;
    const fixed = fixItems(db, team);
    team.splice(0, TEAM_SIZE, ...fixed);
    if (team.some((m) => !itemFits(db, team, m))) continue;
    const key = team.map((m) => m.id).sort().join(',');
    if (!out.has(key)) out.set(key, { team, weight: team.reduce((a, m) => a + rankWeight(pos(m.id)), 0) / TEAM_SIZE });
  }
  return [...out.values()];
}

// 重みの合計を total にする
const scaled = (list, total) => {
  const sum = list.reduce((a, o) => a + o.weight, 0);
  return list.map((o) => ({ ...o, weight: (o.weight * total) / sum }));
};
const totalWeight = (list) => list.reduce((a, o) => a + o.weight, 0);

// 2 つの並びを、どこで切っても割合がほぼ同じになるように混ぜる
function interleave(a, b) {
  const out = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (j >= b.length || (i < a.length && i * b.length <= j * a.length)) out.push(a[i++]);
    else out.push(b[j++]);
  }
  return out;
}

/**
 * 強い候補の計算で相手にする構築群：大会の上位の構築と、使用率から作った構築
 * 大会の構築は、重みの合計の 7 割ほど（少ないときは、数に応じて減らす）。ないときは、使用率から作った構築だけ
 * @param tournaments data/tournament-teams.json の中身（なければ null）
 * @returns { opponents: [{ team, weight, from? }], info: 内訳 }
 */
export function opponentPool(db, { n = 60, seed = 1, tournaments = null } = {}) {
  // 大会の構築は、多くても全体の半分まで（重みの大きいものから）
  const tour = tournamentOpponents(db, tournaments, { limit: Math.floor(n / 2) });
  const usage = buildOpponents(db, { n: n - tour.opponents.length, seed });
  const info = { tournament: tour.opponents.length, usage: usage.length };
  if (!tour.opponents.length) return { opponents: usage, info };
  const share = tournamentShare(tour.opponents.length);
  const weighted = scaled(tour.opponents, (totalWeight(usage) * share) / (1 - share));
  const r = rng(seed + 1);
  const shuffled = weighted.map((o) => [r(), o]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  return { opponents: interleave(shuffled, usage), info: { ...info, ...tour.info, share } };
}

/**
 * 相手の構築群の一部（局所探索の安い見積もりに使う）。大会と使用率の重みの割合は、全体と同じにする
 */
export function subsetOpponents(opponents, k) {
  const tour = opponents.filter((o) => o.from === 'tournament');
  if (!tour.length || opponents.length <= k) return opponents.slice(0, k);
  const usage = opponents.filter((o) => o.from !== 'tournament');
  const share = totalWeight(tour) / totalWeight(opponents);
  const nTour = Math.min(tour.length, Math.round(k * share));
  const top = tour.slice().sort((a, b) => b.weight - a.weight).slice(0, nTour);
  const rest = usage.slice(0, k - nTour);
  if (!top.length || !rest.length) return opponents.slice(0, k);
  return [...scaled(top, share * k), ...scaled(rest, (1 - share) * k)];
}
