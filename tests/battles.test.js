// 公開リプレイの集計。決めた記録で確かめる
import { describe, it, expect } from 'vitest';
import { makeLookup } from '../scripts/fetch-tournaments.mjs';
import { parseBattle, battleStats, rateOf, autoPlayers } from '../scripts/battle-stats.mjs';
import { battleRows, battleDetail, teamOutlook } from '../js/battles.js';

const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
const dex = Object.fromEntries(names.map((name) => [name.toLowerCase(), { name, abilities: ['Basic'], megas: [] }]));
const lookup = makeLookup({ dex, moves: {}, items: [] });
const pack = (list) => list.map((n) => `${n}||Leftovers|Basic|Strike|Jolly||M|||50|`).join(']');
const battle = ({ p1 = 'a', p2 = 'b', r1 = 1500, r2 = 1500, win = 'p1' } = {}) => ({
  id: 'x', time: 0, p1, p2, r1, r2,
  log: [`|showteam|p1|${pack(['Alpha', 'Bravo', 'Charlie'])}`, `|showteam|p2|${pack(['Delta', 'Echo', 'Charlie'])}`, '|start',
    '|switch|p1a: Alpha|Alpha, L50, M|100/100', '|switch|p1b: x|Bravo, L50, M|100/100',
    '|switch|p2a: Echo|Echo, L50, M|100/100', '|switch|p2b: Delta|Delta, L50, M|100/100',
    '|switch|p1a: Charlie|Charlie-Mega, L50, M|100/100', `|win|${win}`].join('\n'),
});
const LOOSE = { mon: [1, 1], vs: [1, 1], lead: [1, 1] };

describe('公開リプレイの集計', () => {
  it('6体・場に出た順・勝者を読む（途中で姿が変わっても、元のポケモンとして数える）', () => {
    const [a, b] = parseBattle(lookup, battle());
    expect(a.seen).toEqual(['alpha', 'bravo', 'charlie']);
    expect(b.seen).toEqual(['echo', 'delta']);
    expect([a.won, b.won]).toEqual([true, false]);
    expect(parseBattle(lookup, { ...battle(), log: '|tie' })).toBe(null);
  });

  it('両方が持つポケモンは数えず、相手ごとの勝率は表と裏で足して1になる', () => {
    const list = [battle(), battle({ p1: 'c' }), battle({ p1: 'd', win: 'p2' })].map((x) => parseBattle(lookup, x));
    const s = battleStats(list, LOOSE);
    expect(s.keys.slice().sort()).toEqual(['alpha', 'bravo', 'delta', 'echo']);
    const rate = (a, b) => s.mons[s.keys.indexOf(a)].vs.find((v) => v[0] === s.keys.indexOf(b))[2];
    expect(rate('alpha', 'delta')).toBeCloseTo(2 / 3, 2);
    expect(rate('alpha', 'delta') + rate('delta', 'alpha')).toBeCloseTo(1, 2);
    expect(s.mons[s.keys.indexOf('alpha')].leads[0][0]).toEqual(['alpha', 'bravo']);
  });

  it('同じ人の試合ばかりなら、誤差を大きくする。レートがない試合は予想に入れない', () => {
    const row = (won, player, diff = null) => ({ won, player, foe: `${player}${Math.random()}`, diff });
    const many = Array.from({ length: 40 }, (_, i) => row(i % 2, i));
    const few = Array.from({ length: 40 }, (_, i) => row(i % 2, i % 2));
    expect(rateOf(few).error).toBeGreaterThan(rateOf(many).error * 2);
    expect(rateOf([row(1, 'a', 100), row(0, 'b')]).expected).toBeCloseTo(0.589, 2);
  });

  it('人には無理な量をこなす対戦者だけを、自動対戦とみなす', () => {
    const at = (p1, h) => ({ p1, p2: `x${p1}${h}`, time: 1796083200 + h * 3600 });
    const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    const games = [...range(40, (i) => at('oneday', i / 10)), ...range(160, (i) => at('always', i * 5)), ...range(39, (i) => at('human', i / 10)), ...range(160, (i) => at('evening', Math.floor(i / 10) * 24 + (i % 10) / 3))];
    expect([...autoPlayers(games)].sort()).toEqual(['always', 'oneday']);
  });

  it('対戦者を区別する値は、集計に残らない', () => {
    const s = battleStats([parseBattle(lookup, battle({ p1: 'SECRET1', p2: 'SECRET2' }))], LOOSE);
    expect(JSON.stringify(s)).not.toContain('SECRET');
  });

  it('画面では、差が誤差の2倍を超えたものだけに印を付け、図鑑にない種族は除く', () => {
    const data = { keys: ['alpha', 'bravo', 'unknown'], mons: [
      { all: [100, 0.5, 0.5, 0.05], seen: 0.7, lead: 0.4, leads: [[['alpha', 'unknown'], 50, 0.5, 0.5, 0.1]], vs: [[1, 90, 0.35, 0.5, 0.05], [2, 90, 0.5, 0.5, 0.05]] },
      { all: [100, 0.5, 0.5, 0.05], seen: 0.7, lead: 0.4, leads: [], vs: [[0, 90, 0.59, 0.5, 0.05]] },
      { all: [100, 0.5, 0.5, 0.05], seen: 0.7, lead: 0.4, leads: [], vs: [] },
    ] };
    expect(battleRows({ dex }, data).map((r) => r.id)).toEqual(['alpha', 'bravo']);
    const d = battleDetail({ dex }, data, 'alpha');
    expect(d.leads).toEqual([]);
    expect(d.vs.map((r) => [r.id, r.verdict])).toEqual([['bravo', 'bad']]);
    expect(battleDetail({ dex }, data, 'bravo').vs[0].verdict).toBe('');
    expect(battleDetail({ dex }, data, 'nothing')).toBe(null);
  });

  it('構築の相性は、6体の差を件数で縮めて足し、苦手な順に並べる。自分も使う相手は除く', () => {
    const mon = (use, vs, leads = []) => ({ all: [500, 0.5, 0.5, 0.02], use, seen: 0.7, lead: 0.4, leads, vs });
    const data = { keys: ['alpha', 'bravo', 'charlie', 'delta'], mons: [
      mon(0.5, [[1, 200, 0.6, 0.5, 0.04], [2, 200, 0.4, 0.5, 0.04], [3, 200, 0.6, 0.5, 0.04]], [[['alpha', 'bravo'], 60, 0.5, 0.5, 0.06], [['alpha', 'charlie'], 90, 0.5, 0.5, 0.05]]),
      mon(0.5, [[2, 200, 0.3, 0.5, 0.04]], [[['alpha', 'bravo'], 70, 0.55, 0.5, 0.06]]), mon(0.4, []), mon(0.1, []),
    ] };
    const o = teamOutlook({ dex }, data, [{ id: 'alpha', item: '' }, { id: 'bravo', item: '' }, { id: 'echo', item: '' }, null]);
    expect(o.known).toBe(2);
    expect(o.foes.map((f) => f.id)).toEqual(['charlie', 'delta']);
    expect(o.foes.map((f) => +f.lean.toFixed(6))).toEqual([-0.15, 0.05]);
    expect(o.leads.map((l) => [l.ids, l.n])).toEqual([[['alpha', 'bravo'], 70]]);
  });
});
