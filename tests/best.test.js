import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { makeDB, megaRuleDB, canMega } from '../js/data.js';
import { buildOpponents, itemFits } from '../js/opponents.js';
import { validTeam, validCandidate, evaluateTeam, searchBest, race, weakSpecies } from '../js/best.js';
import { memberWithItem, memberBattler } from '../js/team.js';
import { weatherMisfits } from '../js/analysis.js';

const read = (f) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
const shared = { dex: read('pokedex.json'), moves: read('moves.json'), names: read('names-ja.json'), meta: read('meta.json') };
const doubles = makeDB({ ...read('doubles.json'), ...shared, history: read('history/doubles.json') });
const singles = makeDB({ ...read('singles.json'), ...shared, history: read('history/singles.json') });

describe('相手の構築群', () => {
  it('規則を守った6体の構築を、重み付きで作る。同じシードなら同じ', () => {
    const opp = buildOpponents(doubles, { n: 20, seed: 3 });
    expect(opp.length).toBeGreaterThan(10);
    for (const o of opp) {
      expect(validTeam(doubles, o.team)).toBe(true);
      expect(o.weight).toBeGreaterThan(0);
    }
    expect(buildOpponents(doubles, { n: 20, seed: 3 }).map((o) => o.team.map((m) => m.id))).toEqual(opp.map((o) => o.team.map((m) => m.id)));
  });
  it('メガシンカバトル（ダブル専用）では、メガシンカできる種族だけ', () => {
    const db = megaRuleDB(doubles);
    for (const o of buildOpponents(db, { n: 10, seed: 1 })) for (const m of o.team) expect(canMega(db, m.id)).toBe(true);
  });
});

describe('一番の構築の探索', () => {
  it('フィールドのシードは、そのフィールドを張る味方がいなければ効かない', () => {
    const seed = { id: 'x', item: 'Electric Seed', moves: [] };
    const plain = { id: 'garchomp', item: '', ability: 'Rough Skin', nature: 'Jolly', moves: ['Earthquake'], sp: [0, 0, 0, 0, 0, 0] };
    const surge = { ...plain, id: 'pincurchin' in doubles.dex ? 'pincurchin' : 'garchomp', ability: 'Electric Surge' };
    expect(itemFits(doubles, [plain, seed], seed)).toBe(false);
    expect(itemFits(doubles, [surge, seed], seed)).toBe(true);
    expect(itemFits(doubles, [plain], { ...plain, item: 'Light Clay' })).toBe(false);
  });
  it('持ち物を決めた型は、持ち物に合う技にする', () => {
    const m = memberWithItem(singles, 'garchomp', 'Choice Scarf');
    for (const mv of m.moves) expect(singles.moves[mv].cat).not.toBe('Status');
  });
  it('評価は、同じシードなら同じ値', () => {
    const opp = buildOpponents(singles, { n: 5, seed: 2 });
    const team = opp[0].team;
    expect(evaluateTeam(singles, team, opp, { battles: 2, seed: 4 })).toBe(evaluateTeam(singles, team, opp, { battles: 2, seed: 4 }));
  });
  it('短い設定でも、規則を守った構築を返す', () => {
    const r = searchBest(doubles, { opponents: 8, searchOpponents: 4, battles: 1, iterations: 6, candidates: 6, raceBattles: 1, keep: 2, patience: 3, seed: 1 });
    expect(validTeam(doubles, r.team.filter(Boolean))).toBe(true);
    expect(r.winRate).toBeGreaterThan(0);
    expect(r.explored).toBeGreaterThan(1);
    // 最後まで残った上位を、勝率の順に並べる
    expect(r.ranking).toHaveLength(2);
    expect(r.ranking[0].envWinRate).toBeGreaterThanOrEqual(r.ranking[1].envWinRate);
    for (const x of r.ranking) expect(x.margin).toBeGreaterThan(0);
  });
  it('天気に頼るのに、構築の天気と合わないメンバーがいる構築は、候補にしない', () => {
    // 使用率から作った構築に、合わないメンバーがいるとは限らないので、決めた構築で確かめる
    const db = { ...doubles, usage: {} };
    const member = (id, ability, moves) => ({ id, item: '', ability, nature: 'Serious', moves, sp: [0, 0, 0, 0, 0, 0] });
    const rest = [
      member('garchomp', 'Rough Skin', ['Earthquake']),
      member('kingambit', 'Defiant', ['Iron Head']),
      member('sylveon', 'Pixilate', ['Hyper Voice']),
      member('primarina', 'Torrent', ['Moonblast']),
      member('gholdengo', 'Good as Gold', ['Shadow Ball']),
    ];
    const misfit = [...rest, member('charizard', 'Blaze', ['Solar Beam'])];
    expect(validTeam(db, misfit)).toBe(true);
    expect(weatherMisfits(misfit.map((m) => memberBattler(db, m))).map((x) => x.id)).toEqual(['charizard']);
    expect(validCandidate(db, misfit)).toBe(false);
    // 天気に頼らない技なら、候補になる
    expect(validCandidate(db, [...rest, member('charizard', 'Blaze', ['Flamethrower'])])).toBe(true);
  });
  it('苦手な相手は、その種族がいる相手の構築ごとに、試合数が足りるものだけ', () => {
    const opponents = [{ team: [{ id: 'a' }, { id: 'b' }] }, { team: [{ id: 'a' }, { id: 'c' }] }];
    const w = weakSpecies({ per: [0.2, 0.6], perGames: 100 }, opponents, { min: 150 });
    expect(w).toEqual([{ id: 'a', rate: 0.4, games: 200 }]);
  });
  it('ふるい落としでは、残った候補ほど多く試合する', () => {
    const opp = buildOpponents(doubles, { n: 6, seed: 5 }).map((o) => ({ ...o, picksVs: new Map(), picksMine: new Map() }));
    const teams = buildOpponents(doubles, { n: 6, seed: 6 }).map((o) => o.team);
    const raced = race(doubles, teams, opp, { battles: 1, keep: 2, seed: 3 });
    expect(raced[0].games).toBeGreaterThan(raced.at(-1).games);
    expect(raced[0].games).toBe(raced[1].games);
  });
});
