// 大会（実際の大会の実績。ふつうのダブルだけ）
import { h, mount, iconButton, pokeIcon, pokemonCombo, toast } from '../ui.js';
import { loadTournamentTeams, loadTournamentResults, loadArticles, jaPokemon, jaItem, jaAbility, jaMove, jaNature, battleForm } from '../data.js';
import { summarize, pokemonStats, comboStats, byRate, byUse, minUse } from '../results.js';
import { toMember, articlesFor } from '../tournaments.js';
import { normalizeTeam } from '../team.js';
import { saveTeam } from './common.js';
import * as store from '../store.js';

const TABS = [['teams', '勝っている構築'], ['pokemon', 'ポケモン'], ['combo', '組み合わせ']];
const PAGE_TEAMS = 10;
const PAGE_ROWS = 30;
const state = { tab: 'teams', order: 'players', placing: 1, sort: 'rate', size: 2, include: '', shown: null };

// 読み込んだデータと、その集計（画面を開いたときに 1 回だけ）
let data;
let stats;

export function renderEvents(app, root) {
  const db = app.db;
  if (!db.doubles || db.megaRule) {
    mount(root, h('section', { class: 'page-head' }, h('h1', {}, '大会の実績'), h('p', { class: 'muted' }, 'ふつうのダブルだけの画面です。上の切り替えで「ダブル」にして、「メガ」を外してください。')));
    return;
  }
  if (data === undefined) {
    mount(root, h('p', { class: 'muted' }, '読み込み中…'));
    Promise.all([loadTournamentTeams(), loadTournamentResults(), loadArticles()]).then(([teams, results, articles]) => {
      data = { teams, results, articles };
      // 読み込みの間に、ほかの画面に移っていたら描かない
      if (location.hash === '#/events') renderEvents(app, root);
    });
    return;
  }
  stats ??= data.results ? summarize(db, data.results) : null;
  if (!data.teams && !stats) {
    mount(root, h('p', { class: 'muted' }, '大会のデータがありません。'));
    return;
  }

  const redraw = () => renderEvents(app, root);
  // 切り替えたら、表示する件数は元に戻す
  const set = (patch) => { Object.assign(state, { shown: null }, patch); redraw(); };
  const body = { teams: () => winning(app, db, set), pokemon: () => pokemon(db, set), combo: () => combos(db, set) }[state.tab]();

  mount(root,
    h('section', { class: 'page-head' },
      h('h1', {}, '大会の実績（ダブル）'),
      stats ? h('p', { class: 'muted' }, `レギュレーション ${stats.regulation}・${period(stats.from, stats.to)}・${stats.tournaments}大会・${stats.entries.length}構築（全参加者）`) : null,
      stats ? h('ul', { class: 'muted small notes' },
        h('li', {}, `全参加者の平均勝率は ${pct(stats.base)}（負けの記録のほうが多いため、50%にならない）。これと比べて読む`),
        h('li', {}, '使う人の腕の影響が大きく、構築の強さだけの数字ではない。同じ人が何度も出れば、そのたびに数える'),
      ) : null,
      h('p', { class: 'muted small' }, '出典: ', ext('https://play.limitlesstcg.com/', 'Limitless'), '（有志が開く大会）'),
    ),
    seg(TABS, state.tab, (tab) => set({ tab }), 'tabs'),
    body,
  );
}

const pct = (v) => `${(v * 100).toFixed(1)}%`;
const day = (d) => d.slice(5, 10).replace('-', '/');
const period = (from, to) => `${day(from)}〜${day(to)}`;
const ext = (href, label) => h('a', { href, target: '_blank', rel: 'noopener', class: 'ext-link inline' }, label);
const seg = (items, value, onPick, cls = '') =>
  h('div', { class: `seg ${cls}` }, items.map(([v, label]) => h('button', { type: 'button', class: v === value ? 'on' : '', onclick: () => onPick(v) }, label)));

// 件数を区切って出す
function paged(items, size, draw) {
  const limit = state.shown ?? size;
  const list = h('ol', { class: 'suggest-list' });
  const more = h('div', { class: 'more' });
  const fill = (n) => {
    mount(list, items.slice(0, n).map(draw));
    mount(more, items.length > n ? h('button', { class: 'btn', type: 'button', onclick: () => { state.shown = n + size * 2; fill(state.shown); } }, `もっと見る（残り${items.length - n}件）`) : null);
  };
  fill(limit);
  return [list, more];
}

// ---------- 勝っている構築 ----------

function winning(app, db, set) {
  const list = (data.teams?.tournaments ?? []).flatMap((t) => t.teams
    .filter((x) => x.placing <= state.placing && x.team.every((m) => db.dex[m.id]))
    .map((x) => ({ ...x, t })));
  list.sort(state.order === 'players'
    ? (a, b) => b.t.players - a.t.players || b.t.date.localeCompare(a.t.date) || a.placing - b.placing
    : (a, b) => b.t.date.localeCompare(a.t.date) || b.t.players - a.t.players || a.placing - b.placing);
  return [
    h('div', { class: 'row' },
      seg([['players', '人数の多い順'], ['date', '新しい順']], state.order, (order) => set({ order })),
      seg([[1, '優勝'], [4, '上位4'], [8, '上位8']], state.placing, (placing) => set({ placing })),
    ),
    h('p', { class: 'muted small' }, '新しい20大会の上位の構築。能力ポイントは公開されないので、同じポケモンの使用率の配分から推定しています。'),
    list.length ? paged(list, PAGE_TEAMS, (x) => teamCard(app, db, x)) : h('p', { class: 'muted' }, '構築がありません。'),
  ];
}

function teamCard(app, db, { t, placing, record, team }) {
  const members = team.map((m) => toMember(db, m));
  const score = [record.wins, record.losses, ...(record.ties ? [record.ties] : [])].join('-');
  return h('li', { class: 'card suggest' },
    h('div', { class: 'suggest-head' },
      h('span', { class: `rank-badge${placing === 1 ? '' : ' sub'}` }, placing === 1 ? '優勝' : `${placing}位`),
      h('span', { class: 'small' }, `${t.players}人・${day(t.date)}・${score}`),
      h('span', { class: 'actions event-actions' },
        iconButton('save', '保存', () => saveTeam(app, normalizeTeam(members))),
        h('button', { class: 'btn primary', type: 'button', onclick: () => useTeam(app, members) }, 'この構築を使う')),
    ),
    h('p', { class: 'small event-name' }, ext(t.url, t.name)),
    articlesFor(data.articles, data.teams.regulation, team).map((a) => h('p', { class: 'small event-article' },
      h('span', { class: 'muted' }, a.same === 6 ? '参考: ' : `似た構築の参考（${a.same}体が同じ）: `),
      ext(a.url, a.title), a.video ? ['・', ext(a.video, '動画')] : null,
      h('span', { class: 'muted' }, `（${a.by}）`))),
    h('div', { class: 'suggest-members' }, members.map((m) => {
      const form = battleForm(db, m.id, m.item);
      return h('a', { class: 'suggest-mon', href: `#/p/${m.id}` },
        h('span', { class: 'suggest-mon-head' }, pokeIcon(db, m.id, m.item), h('span', { class: 'slot-name' }, form.name)),
        h('span', { class: 'muted small' }, m.item ? jaItem(db, m.item) : '持ち物なし'),
        h('span', { class: 'muted small' }, `${jaAbility(db, m.ability)}・${jaNature(db, m.nature)}`),
        h('span', { class: 'event-moves' }, m.moves.filter(Boolean).map((mv) => h('span', {}, jaMove(db, mv)))),
        h('span', { class: 'muted event-sp' }, `推定 ${m.sp.join('-')}`),
      );
    })),
  );
}

function useTeam(app, members) {
  const cur = store.getTeam(app.key);
  if (cur.some(Boolean) && !confirm('いまの構築を、この構築で置き換えますか？')) return;
  store.setTeam(app.key, normalizeTeam(members));
  toast('構築に入れました（能力ポイントは推定です）');
  app.go('#/team');
}

// ---------- ポケモン・組み合わせ ----------

// 勝率（平均より上か下かで色を変える）と、試合数・使用数・上位8に入った割合
const statLine = (s) => h('span', { class: 'stat-line' },
  h('span', { class: `stat-rate ${s.rate >= stats.base ? 'good' : 'bad'}` }, pct(s.rate)),
  h('span', { class: 'muted small' }, `${s.games}試合・${s.n}構築・上位8 ${(s.topRate * 100).toFixed(0)}%`),
);

const sortSeg = (set) => seg([['rate', '勝率順'], ['use', '使用数順']], state.sort, (sort) => set({ sort }));
const sorted = (rows) => rows.slice().sort(state.sort === 'use' ? byUse : byRate);
const RATE_NOTE = '勝率順は、試合数が少ないものが上に来ないように平均に寄せた値で並べます（表示は、そのままの勝率）。';

function pokemon(db, set) {
  if (!stats) return h('p', { class: 'muted' }, '集計のデータがありません。');
  const rows = sorted(pokemonStats(db, stats));
  const n = stats.entries.length;
  return [
    h('div', { class: 'row' }, sortSeg(set)),
    h('p', { class: 'muted small' }, `${minUse('pokemon', n)}構築以上（メガシンカは持ち物ごとに分けて${minUse('mega', n)}構築以上）。${RATE_NOTE}`),
    paged(rows, PAGE_ROWS, (s) => {
      const form = battleForm(db, s.id, s.stone);
      return h('li', { class: 'card stat-card' },
        h('a', { class: 'stat-link', href: `#/p/${s.id}` },
          pokeIcon(db, s.id, s.stone),
          h('span', { class: 'stat-main' },
            h('span', { class: 'stat-name' }, s.stone ? form.name : jaPokemon(db, s.id)),
            statLine(s)),
        ));
    }),
  ];
}

function combos(db, set) {
  if (!stats) return h('p', { class: 'muted' }, '集計のデータがありません。');
  const rows = sorted(comboStats(stats, state.size, { include: state.include || null }));
  const n = stats.entries.length;
  return [
    h('div', { class: 'row' }, seg([[2, '2体'], [3, '3体'], [6, '同じ6体']], state.size, (size) => set({ size })), sortSeg(set)),
    pokemonCombo(db, { value: state.include, placeholder: 'このポケモンを含むものに絞る', onPick: (id) => set({ include: id || '' }) }),
    h('p', { class: 'muted small' }, `${minUse(state.size, n)}構築以上。持ち物やメガシンカは分けません。${RATE_NOTE}`),
    rows.length
      ? paged(rows, PAGE_ROWS, (s) => h('li', { class: 'card stat-card' },
        h('div', { class: 'combo-mons' }, s.ids.map((id) => h('a', { class: 'combo-mon', href: `#/p/${id}` }, pokeIcon(db, id), h('span', {}, jaPokemon(db, id))))),
        statLine(s)))
      : h('p', { class: 'muted' }, '条件に合う組み合わせがありません。'),
  ];
}
