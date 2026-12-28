// 実戦のデータから選んだ構築が、規則に合い、名前を引けるか
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (f) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
const dex = read('pokedex.json');
const names = read('names-ja.json');
const over = read('names-ja-overrides.json');
const known = (kind, k) => names[kind]?.[k] ?? over[kind]?.[k];

describe('実戦のデータから選んだ構築', () => {
  for (const { name, team } of read('picks.json').doubles) {
    it(name, () => {
      expect(team).toHaveLength(6);
      expect(new Set(team.map((m) => dex[m.id].base)).size).toBe(6);
      expect(new Set(team.map((m) => m.item)).size).toBe(6);
      for (const m of team) {
        expect(m.moves).toHaveLength(4);
        expect(m.sp.reduce((a, b) => a + b)).toBe(66);
        expect(Math.max(...m.sp)).toBeLessThanOrEqual(32);
        expect(dex[m.id].abilities).toContain(m.ability);
        for (const [kind, k] of [['pokemon', m.id], ['items', m.item], ['natures', m.nature], ...m.moves.map((v) => ['moves', v])]) expect(known(kind, k), k).toBeTruthy();
      }
    });
  }
});
