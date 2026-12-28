// 公開リプレイの集計（data/battle-stats.json）を、画面で読む形にする

// 予想との差が、誤差のこの倍を超えたら「差がある」とみなす
const CLEAR = 2;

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
