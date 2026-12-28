// 公開リプレイから、ポケモンごとの選出・先発・相手ごとの勝率を集計して data/battle-stats.json に書く
// 使い方: node scripts/battle-stats.mjs <replays.jsonl> [...]
// 1行 = { id, time, p1, p2, r1, r2, log }。p1・p2 は対戦者を区別するための値で、誤差の計算だけに使い、書き出さない
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { makeLookup, SPECIES_ALIASES } from './fetch-tournaments.mjs';
import { isMegaStone } from '../js/data.js';

const DATA = new URL('../data/', import.meta.url);
const REGULATION = 'M-D';
// [試合数, 人数] の下限。人数は、自分側と相手側の少ないほう。これより少ないものは書き出さない（件数が少ないと、数人の成績だけで決まる）
const MIN = { mon: [200, 30], vs: [80, 20], lead: [40, 10] };
const MAX_LEADS = 8;
// 自動対戦とみなす量（リプレイの標本の中で）：1日の試合数、または合計の試合数と、出現した時間帯の数
const AUTO = { day: 40, total: 150, hours: 20 };
// レートの差 100 あたりの、勝ちやすさ（ロジットの傾き。同じリプレイから求めた）
const RATING_SLOPE = 0.36;

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const baseName = (s) => norm(String(s).split('-')[0]);

/** 人には無理な量をこなしている対戦者（自動対戦のアカウント）。games は { p1, p2, time } の一覧 */
export function autoPlayers(games, limit = AUTO) {
  const players = new Map();
  for (const { p1, p2, time } of games) {
    const t = new Date(time * 1000).toISOString();
    for (const p of [p1, p2]) {
      const v = players.get(p) ?? players.set(p, { n: 0, days: new Map(), hours: new Set() }).get(p);
      v.n++;
      v.days.set(t.slice(0, 10), (v.days.get(t.slice(0, 10)) ?? 0) + 1);
      v.hours.add(t.slice(11, 13));
    }
  }
  return new Set([...players].filter(([, v]) => Math.max(...v.days.values()) >= limit.day || (v.n >= limit.total && v.hours.size >= limit.hours)).map(([p]) => p));
}

/** リプレイの記録を、両者の6体・場に出た順・勝者にする。読めないものは null */
export function parseBattle(lookup, { log, ...x }) {
  const lines = log.split('\n');
  const win = lines.find((l) => /^\|win\|p[12]$/.test(l))?.slice(5);
  if (!win) return null;
  const sides = ['p1', 'p2'].map((p) => {
    const packed = lines.find((l) => l.startsWith(`|showteam|${p}|`))?.slice(13);
    if (!packed) return null;
    const team = packed.split(']').map((m) => {
      const [name, species, item] = m.split('|');
      const raw = species || name;
      const id = lookup.species.get(norm(raw)) ?? lookup.species.get(SPECIES_ALIASES[baseName(raw)]) ?? lookup.species.get(baseName(raw));
      if (!id) return null;
      const stone = lookup.items.get(norm(item)) ?? item;
      return { id, base: baseName(raw), key: isMegaStone({ dex: lookup.dex }, id, stone) ? `${id}|${stone}` : id };
    });
    if (team.some((m) => !m)) return null;
    const seen = [];
    for (const l of lines) {
      const m = l.match(/^\|(?:switch|drag)\|(p[12])[ab]: [^|]*\|([^,|]+)/);
      if (m?.[1] !== p) continue;
      // 途中で姿が変わることがあるので、元の名前で6体と照らす
      const mon = team.find((t) => t.base === baseName(m[2]));
      if (mon && !seen.includes(mon.id)) seen.push(mon.id);
    }
    const [mine, other] = p === 'p1' ? ['r1', 'r2'] : ['r2', 'r1'];
    return { player: x[p], won: p === win, diff: x[mine] && x[other] ? x[mine] - x[other] : null, team, keys: new Set(team.map((m) => m.key)), seen };
  });
  return sides.every((s) => s && s.seen.length >= 2) ? sides : null;
}

// 勝率・レート差からの予想・誤差。誤差は、試合ごと・自分ごと・相手ごとに数えたうちの、一番大きいもの
export function rateOf(rows) {
  const n = rows.length;
  const rate = rows.reduce((a, r) => a + r.won, 0) / n;
  const spread = (who) => {
    const sums = new Map();
    for (const r of rows) sums.set(r[who], (sums.get(r[who]) ?? 0) + r.won - rate);
    return Math.sqrt([...sums.values()].reduce((a, v) => a + v * v, 0)) / n;
  };
  const rated = rows.filter((r) => r.diff !== null);
  const expected = rated.length ? rated.reduce((a, r) => a + 1 / (1 + Math.exp((-RATING_SLOPE * r.diff) / 100)), 0) / rated.length : 0.5;
  return { n, rate, expected, error: Math.max(Math.sqrt((rate * (1 - rate)) / n), spread('player'), spread('foe')) };
}

/** 集計。どの表も、書き出す件数と人数の下限を満たすものだけ */
export function battleStats(battles, min = MIN) {
  const mons = new Map();
  const vs = new Map();
  const holders = new Map();
  const push = (map, key, row) => (map.get(key) ?? map.set(key, []).get(key)).push(row);
  for (const sides of battles) {
    sides.forEach((s, i) => {
      for (const k of s.keys) holders.set(k, (holders.get(k) ?? 0) + 1);
      const o = sides[1 - i];
      const row = { won: +s.won, player: s.player, foe: o.player, diff: s.diff, seen: s.seen };
      for (const m of s.team) {
        // 両方が持っている試合は、必ず1勝1敗になるので数えない
        if (o.keys.has(m.key)) continue;
        push(mons, m.key, { ...row, id: m.id });
        for (const k of o.keys) if (!s.keys.has(k)) push(vs, `${m.key}>${k}`, row);
      }
    });
  }
  const enough = (rows, [n, players]) => rows.length >= n && ['player', 'foe'].every((who) => new Set(rows.map((r) => r[who])).size >= players);
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const cells = (rows) => { const s = rateOf(rows); return [s.n, r3(s.rate), r3(s.expected), r3(s.error)]; };
  const byCount = (a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1);
  const kept = [...mons].filter(([, rows]) => enough(rows, min.mon)).sort(byCount);
  const keys = kept.map(([k]) => k);
  return {
    keys,
    mons: kept.map(([key, rows]) => {
      const leads = new Map();
      for (const r of rows) push(leads, r.seen.slice(0, 2).sort().join('+'), r);
      return {
        all: cells(rows),
        use: r3(holders.get(key) / (battles.length * 2)),
        seen: r3(rows.filter((r) => r.seen.includes(r.id)).length / rows.length),
        lead: r3(rows.filter((r) => r.seen.slice(0, 2).includes(r.id)).length / rows.length),
        leads: [...leads].filter(([, l]) => enough(l, min.lead)).sort(byCount).slice(0, MAX_LEADS).map(([k, l]) => [k.split('+'), ...cells(l)]),
        // [相手の番号（keys の位置）, 試合数, 勝率, 予想, 誤差]
        vs: keys.flatMap((k, i) => { const l = vs.get(`${key}>${k}`); return l && enough(l, min.vs) ? [[i, ...cells(l)]] : []; }),
      };
    }),
  };
}

async function main() {
  const files = process.argv.slice(2);
  if (!files.length) throw new Error('リプレイのファイルを渡してください');
  const json = async (f) => JSON.parse(await readFile(new URL(f, DATA), 'utf8'));
  const [dex, names] = await Promise.all([json('pokedex.json'), json('names-ja.json')]);
  const lookup = makeLookup({ dex, moves: {}, items: [...new Set([...Object.keys(names.items), ...(await json('tournament-results.json')).keys.map((k) => k[1])])] });
  const ids = new Set();
  const games = [];
  const battles = [];
  const players = new Set();
  let from = Infinity;
  let to = 0;
  for (const f of files) {
    for await (const line of createInterface({ input: createReadStream(f) })) {
      if (!line) continue;
      const x = JSON.parse(line);
      if (ids.has(x.id)) continue;
      ids.add(x.id);
      games.push({ p1: x.p1, p2: x.p2, time: x.time, sides: parseBattle(lookup, x) });
    }
  }
  const auto = autoPlayers(games);
  for (const { p1, p2, time, sides } of games) {
    if (!sides || auto.has(p1) || auto.has(p2)) continue;
    battles.push(sides);
    players.add(p1).add(p2);
    from = Math.min(from, time);
    to = Math.max(to, time);
  }
  const date = (t) => new Date(t * 1000).toISOString().slice(0, 10);
  const out = { source: 'https://replay.pokemonshowdown.com/', regulation: REGULATION, from: date(from), to: date(to), battles: battles.length, players: players.size, ...battleStats(battles) };
  await writeFile(new URL('battle-stats.json', DATA), `${JSON.stringify(out)}\n`);
  console.log(`${ids.size}件のうち${battles.length}試合・${players.size}人（自動対戦とみなした${auto.size}アカウントの試合は除く） → ${out.keys.length}種類`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
