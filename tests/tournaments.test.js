// 大会の構築の取得と、相手の構築群への組み込み。日ごとに変わる data/ は読まず、決めた入力で確かめる
import { describe, it, expect } from 'vitest';
import { makeDB, megaRuleDB } from '../js/data.js';
import { spreadFor } from '../js/team.js';
import { buildOpponents, opponentPool, subsetOpponents } from '../js/opponents.js';
import { tournamentOpponents, tournamentShare, articlesFor } from '../js/tournaments.js';
import { _internal } from '../js/sim.js';
import { regulationOf, currentRegulation, selectTournaments, makeLookup, topTeams, allEntries } from '../scripts/fetch-tournaments.mjs';
import { encodeResults, decodeResults, summarize, pokemonStats, comboStats, minUse } from '../js/results.js';

const mon = (name, extra = {}) => ({ name, base: name, types: ['Normal'], abilities: ['Basic'], stats: [180, 120, 100, 120, 100, 100], weight: 50, megas: [], ...extra });
const mega = (name) => mon(name, { megas: [{ title: `Mega ${name}`, form: 'Mega', types: ['Fire'], abilities: ['Drought'], stats: [180, 160, 120, 160, 120, 130], weight: 90 }] });
const IDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliett', 'kilo', 'lima'];
const DEX = Object.fromEntries(IDS.map((id) => {
  const name = id[0].toUpperCase() + id.slice(1);
  return [id, ['alpha', 'bravo'].includes(id) ? mega(name) : mon(name)];
}));
const MOVES = {
  Strike: { type: 'Normal', cat: 'Physical', power: 80, acc: 100, prio: 0, target: 'normal' },
  Beam: { type: 'Normal', cat: 'Special', power: 80, acc: 100, prio: 0, target: 'normal' },
  Protect: { type: 'Normal', cat: 'Status', power: 0, acc: null, prio: 4, target: 'self' },
};
const SPREADS = [[50, [32, 32, 2, 0, 0, 0]], [30, [2, 32, 0, 0, 0, 32]], [20, [2, 0, 0, 32, 0, 32]]];
const usage = Object.fromEntries(IDS.map((id, i) => [id, {
  moves: [['Strike', 90], ['Protect', 80]], items: [['Leftovers', 50], [`item${i}`, 40]], abilities: [['Basic', 100]],
  natures: [['Adamant', 60]], spreads: SPREADS, teammates: IDS.filter((x) => x !== id),
}]));
const db = makeDB({
  format: 'doubles', ranking: IDS.map((id, i) => ({ id, pos: i + 1 })), usage, dex: DEX, moves: MOVES,
  names: { pokemon: {}, moves: {}, items: {}, abilities: {}, natures: {} }, history: { dates: [], ranks: {} }, meta: {},
});

const member = (id, item = '') => ({ id, item, ability: 'Basic', nature: 'Jolly', moves: ['Strike', 'Protect'] });
const team = (ids) => ids.map((id) => member(id));
const tournament = (n, date, players, teams) => ({
  name: `T${n}`, date: `${date}T00:00:00.000Z`, players, url: `https://example.test/${n}`,
  teams: teams.map((t, i) => ({ placing: i + 1, record: { wins: 1, losses: 0, ties: 0 }, team: t })),
});
const DATA = {
  regulation: 'M-D',
  tournaments: [
    tournament(1, '2026-12-20', 64, [team(IDS.slice(0, 6)), team(IDS.slice(6, 12))]),
    tournament(2, '2026-12-06', 64, [team(['alpha', 'charlie', 'echo', 'golf', 'india', 'kilo'])]),
  ],
};

describe('大会の一覧から使う大会を選ぶ', () => {
  const list = (items) => items.map(([name, format, players = 64, date = '2026-12-10T00:00:00.000Z'], i) => ({ id: `t${i}`, name, format, players, date }));

  it('規定は大会名を先にし、format はその次', () => {
    expect(regulationOf({ name: 'Cup (Reg M-D)', format: 'M-C' }, new Set())).toBe('M-D');
    expect(regulationOf({ name: '𝗪𝗲𝗲𝗸𝗹𝘆 𝗠-𝐃 𝗧𝗼𝘂𝗿', format: 'CUSTOM' }, new Set())).toBe('M-D');
    expect(regulationOf({ name: 'Series M/D #3', format: 'CUSTOM' }, new Set())).toBe('M-D');
    expect(regulationOf({ name: 'Series|MD|#87', format: 'CUSTOM' }, new Set(['M-D']))).toBe('M-D');
    expect(regulationOf({ name: 'Friday Cup', format: 'M-C' }, new Set())).toBe('M-C');
    expect(regulationOf({ name: 'Friday Cup', format: 'CUSTOM' }, new Set())).toBe(null);
  });

  it('2件以上ある中で、一番新しい規定を選ぶ', () => {
    expect(currentRegulation(list([['A M-C', 'CUSTOM'], ['B M-C', 'CUSTOM'], ['C M-D', 'CUSTOM'], ['D', 'M-D'], ['E M-E', 'CUSTOM']]))).toBe('M-D');
    expect(currentRegulation(list([['A', 'CUSTOM']]))).toBe(null);
  });

  it('人数が足りない大会・縛りのある大会・始まったばかりの大会は除き、新しい順に20件まで', () => {
    const many = Array.from({ length: 25 }, (_, i) => [`Cup ${i} M-D`, 'CUSTOM', 40, `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`]);
    const { regulation, tournaments } = selectTournaments(list([
      ...many,
      ['Off Meta M-D', 'CUSTOM', 100, '2026-12-26T00:00:00.000Z'],
      ['Monotype (M-D)', 'CUSTOM', 100, '2026-12-26T00:00:00.000Z'],
      ['Small M-D', 'CUSTOM', 31, '2026-12-26T00:00:00.000Z'],
      ['Now M-D', 'CUSTOM', 100, '2026-12-27T00:00:00.000Z'],
    ]), { now: Date.parse('2026-12-27T01:00:00.000Z') });
    expect(regulation).toBe('M-D');
    expect(tournaments).toHaveLength(20);
    expect(tournaments[0].name).toBe('Cup 24 M-D');
    expect(tournaments.every((t) => t.name.startsWith('Cup'))).toBe(true);
  });
});

describe('順位表から構築を取り出す', () => {
  const lookup = makeLookup({ dex: DEX, moves: MOVES, items: ['Leftovers'] });
  const deck = (ids, extra = {}) => ids.map((id) => ({ id, name: id, item: 'leftovers', ability: 'basic', nature: 'jolly', attacks: ['Strike', 'Protect'], ...extra }));
  const player = (placing, decklist, extra = {}) => ({ name: 'someone', player: 'someone-id', country: 'XX', placing, decklist, drop: null, record: { wins: 3, losses: 1, ties: 0 }, ...extra });
  const six = IDS.slice(0, 6);

  it('上位8人までを、こちらの名前にそろえる。参加者の名前・ID・国は残さない', () => {
    const { teams } = topTeams(lookup, [player(1, deck(six)), player(9, deck(six))]);
    expect(teams).toHaveLength(1);
    expect(teams[0].team[0]).toEqual({ id: 'alpha', item: 'Leftovers', ability: 'Basic', nature: 'Jolly', moves: ['Strike', 'Protect'] });
    expect(JSON.stringify(teams)).not.toMatch(/someone|XX/);
  });

  it('棄権・6体そろわない・図鑑にない種族や技の構築は飛ばして、数える', () => {
    const { teams, skipped } = topTeams(lookup, [
      player(1, deck(six), { drop: 3 }),
      player(2, deck(six.slice(0, 5))),
      player(3, deck([...six.slice(0, 5), 'unknown'])),
      player(4, deck(six, { attacks: ['Nothing'] })),
    ]);
    expect(teams).toHaveLength(0);
    expect(skipped).toEqual({ '途中で棄権': 1, '6体そろわない': 1, '種族 unknown': 1, '技 Nothing': 1 });
  });
});

describe('大会の構築を相手にする', () => {
  it('性格と技に合う、よく使われる配分を当てる', () => {
    expect(spreadFor(db, 'alpha', ['Strike'], '', 'Jolly')).toEqual({ nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32] });
    expect(spreadFor(db, 'alpha', ['Strike'], '', 'Brave').sp).toEqual([32, 32, 2, 0, 0, 0]);
    expect(spreadFor(db, 'alpha', ['Beam'], '', 'Modest').sp).toEqual([2, 0, 0, 32, 0, 32]);
  });

  it('順位が高く、人数が多く、新しいほど重い', () => {
    const { opponents, info } = tournamentOpponents(db, DATA);
    const w = (first) => opponents.find((o) => o.team.map((m) => m.id).join() === first).weight;
    expect(w(IDS.slice(0, 6).join())).toBeGreaterThan(w(IDS.slice(6, 12).join()));
    expect(w(IDS.slice(0, 6).join())).toBeGreaterThan(w('alpha,charlie,echo,golf,india,kilo'));
    expect(info).toEqual({ regulation: 'M-D', tournaments: 2, from: '2026-12-06', to: '2026-12-20' });
  });

  it('5体以上が同じ構築はまとめて、重みが数の分だけは増えないようにする', () => {
    const same = team(IDS.slice(0, 6));
    const other = [...same.slice(0, 5), member('golf')];
    const data = (teams) => ({ regulation: 'M-D', tournaments: [{ ...tournament(1, '2026-12-20', 64, teams), teams: teams.map((t) => ({ placing: 1, team: t })) }] });
    const total = (d) => tournamentOpponents(db, d).opponents.reduce((a, o) => a + o.weight, 0);
    expect(total(data([same, other, same, other]))).toBeCloseTo(total(data([same])) * 2);
  });

  it('大会の構築がなければ、使用率から作る構築だけ', () => {
    const usageOnly = buildOpponents(db, { n: 10, seed: 3 });
    for (const tournaments of [null, { tournaments: [] }]) {
      expect(opponentPool(db, { n: 10, seed: 3, tournaments })).toEqual({ opponents: usageOnly, info: { tournament: 0, usage: usageOnly.length } });
    }
  });

  it('大会の構築の重みの割合は、構築の数に応じる。同じシードなら同じ', () => {
    const { opponents, info } = opponentPool(db, { n: 20, seed: 3, tournaments: DATA });
    const sum = (list) => list.reduce((a, o) => a + o.weight, 0);
    const tour = opponents.filter((o) => o.from === 'tournament');
    expect(tour).toHaveLength(3);
    expect(info).toMatchObject({ tournament: 3, usage: opponents.length - 3, regulation: 'M-D' });
    expect(sum(tour) / sum(opponents)).toBeCloseTo(tournamentShare(3));
    expect(tournamentShare(100)).toBeCloseTo(0.7);
    expect(opponentPool(db, { n: 20, seed: 3, tournaments: DATA })).toEqual({ opponents, info });
    const part = subsetOpponents(opponents, 10);
    expect(part).toHaveLength(10);
    expect(sum(part.filter((o) => o.from === 'tournament')) / sum(part)).toBeCloseTo(tournamentShare(3));
  });

  it('メガシンカバトルは、6体ともメガシンカできる構築だけ', () => {
    expect(tournamentOpponents(megaRuleDB(db), DATA).opponents).toHaveLength(0);
  });
});

describe('メガストーンを2つ持つ構築', () => {
  const two = [member('alpha', 'Alphaite'), member('bravo', 'Bravoite'), member('charlie'), member('delta')]
    .map((m) => ({ ...m, sp: [0, 0, 0, 0, 0, 0] }));
  const start = (picks) => _internal.newBattle(db, [two, two], [picks, picks], 1).sides[0].mons;

  it('メガシンカするのは、選んだ順の最初の1体だけ。ほかは元のすがたと特性', () => {
    const [alpha, bravo] = start(['alpha', 'bravo', 'charlie', 'delta']);
    expect([alpha.b.mega, alpha.b.ability]).toEqual([true, 'Drought']);
    expect([bravo.b.mega, bravo.b.ability, bravo.item]).toEqual([false, 'Basic', 'Bravoite']);
    expect(bravo.b.stats[1]).toBeLessThan(alpha.b.stats[1]);
    const [first, second] = start(['bravo', 'alpha', 'charlie', 'delta']);
    expect([first.b.mega, second.b.mega]).toEqual([true, false]);
  });
});

describe('全参加者の実績', () => {
  const lookup = makeLookup({ dex: DEX, moves: MOVES, items: ['Leftovers', 'Alphaite'] });
  const player = (placing, wins, losses, ids, extra = {}) => ({ name: 'someone', player: 'someone-id', country: 'XX', placing, record: { wins, losses, ties: 1 }, drop: null, decklist: ids.map((id) => ({ id, name: id, item: 'leftovers', attacks: ['Nothing'] })), ...extra });
  const six = IDS.slice(0, 6);
  const file = (entries) => encodeResults({ source: 'x', regulation: 'M-D', tournaments: [{ name: 'T', date: '2026-12-20T00:00:00.000Z', players: 64, url: 'https://example.test/1', entries }] });

  it('1戦もしていない人・6体そろわない構築は除く。途中で棄権した人は数える', () => {
    const entries = allEntries(lookup, [
      player(3, 2, 1, six, { drop: 3 }), player(1, 5, 0, six), player(2, 0, 0, six), player(4, 1, 1, six.slice(0, 5)), player(5, 1, 1, [...six.slice(0, 5), 'unknown']),
    ]);
    expect(entries.map((e) => [e.placing, e.wins, e.losses])).toEqual([[3, 2, 1], [1, 5, 0]]);
    expect(entries[0].team[0]).toEqual(['alpha', 'Leftovers']);
  });

  it('順位の順に並べて詰め、元に戻せる。参加者の名前・ID・国は残さない', () => {
    const entries = allEntries(lookup, [player(3, 2, 1, six), player(1, 5, 0, IDS.slice(6, 12))]);
    const data = file(entries);
    expect(data.tournaments[0].entries.map((e) => e[0])).toEqual([1, 3]);
    expect(data.keys).toHaveLength(12);
    expect(decodeResults(data).tournaments[0].entries).toEqual([entries[1], entries[0]]);
    expect(JSON.stringify(data)).not.toMatch(/someone|XX/);
  });

  it('使用数の下限は、構築が少ないときは割合で下げる', () => {
    expect([minUse('pokemon', 1684), minUse('mega', 1500), minUse(6, 5000)]).toEqual([60, 30, 5]);
    expect([minUse('pokemon', 750), minUse(2, 150), minUse(6, 10)]).toEqual([30, 4, 2]);
  });

  it('ポケモンはメガストーンごとに分け、組み合わせは種族で数える', () => {
    const team = (stone) => six.map((id) => [id, id === 'alpha' ? stone : 'Leftovers']);
    const summary = summarize(db, file([
      { placing: 1, wins: 6, losses: 0, team: team('Alphaite') },
      { placing: 9, wins: 1, losses: 3, team: team('Alphaite') },
      { placing: 10, wins: 3, losses: 3, team: team('Leftovers') },
      { placing: 11, wins: 0, losses: 4, team: IDS.slice(6, 12).map((id) => [id, '']) },
    ]));
    expect(summary.base).toBeCloseTo(10 / 20);
    const rows = pokemonStats(db, summary);
    const mega = rows.find((r) => r.id === 'alpha' && r.stone === 'Alphaite');
    expect(mega).toMatchObject({ n: 2, wins: 7, games: 10, rate: 0.7, topRate: 0.5 });
    expect(mega.adjusted).toBeCloseTo((7 + 0.5 * 100) / 110);
    // 下限（構築が少ないので 2）に満たないものは出さない
    expect(rows.some((r) => r.id === 'alpha' && !r.stone)).toBe(false);
    const pair = comboStats(summary, 2).find((r) => r.key === 'alpha+bravo');
    expect(pair).toMatchObject({ n: 3, wins: 10, games: 16 });
    expect(comboStats(summary, 2, { include: 'golf' })).toEqual([]);
    expect(comboStats(summary, 6)[0].adjusted).toBeCloseTo((10 + 0.5 * 30) / 46);
  });
});

describe('構築の解説へのリンク', () => {
  const data = { articles: [{ title: 'x', regulation: 'M-D', team: ['a', 'b', 'c', 'd', 'e', 'f'] }] };
  const team = (...ids) => ids.map((id) => ({ id }));
  it('5体以上が同じ構築にだけ出し、同じ数を数える', () => {
    expect(articlesFor(data, 'M-D', team('a', 'b', 'c', 'd', 'e', 'z'))[0].same).toBe(5);
    expect(articlesFor(data, 'M-D', team('a', 'b', 'c', 'd', 'y', 'z'))).toEqual([]);
  });
  it('規定が違うときと、データがないときは出さない', () => {
    expect(articlesFor(data, 'M-E', team('a', 'b', 'c', 'd', 'e', 'f'))).toEqual([]);
    expect(articlesFor(null, 'M-D', team('a', 'b'))).toEqual([]);
  });
});
