// 構築（6体の編集と、環境への相性・相方の提案・タイプ相性・すばやさ）
import { h, mount, typeBadges, typeBadge, icon, iconButton, pokemonCombo, nameCombo, toast, scoreClass, scoreMark, duelDamage, DUEL_LEGEND, pokeIcon } from '../ui.js';
import { jaPokemon, jaItem, jaAbility, jaMove, jaNature, usageOf, allUsed, battleForm, isMegaStone, moveData, canMega, loadBattleStats } from '../data.js';
import { STATS, STAT_JA, NATURES, SP_TOTAL, SP_MAX, validateSpread } from '../stats.js';
import { TYPE_JA } from '../types.js';
import { defaultMember, memberBattler, encodeTeam, decodeTeam, toShowdown, fromShowdown, toJapaneseText, normalizeTeam } from '../team.js';
import { threatReport, suggestTeammates, defenseTable, offenseTable, speedList, teamSupport, supportNames, bulkPlans, basicPlan } from '../analysis.js';
import * as store from '../store.js';
import { teamOutlook } from '../battles.js';
import { formatLabel, saveTeam, whole, battleName, battleLine } from './common.js';

const ui = { editing: null, tab: store.getPref('teamTab', 'threats'), threatN: store.getPref('threatN', 30) };

export function renderTeam(app, root, shared) {
  if (shared) {
    const t = decodeTeam(shared);
    const cur = store.getTeam(app.key);
    if (t && (!cur.some(Boolean) || confirm('共有された構築で、いまの構築を置き換えますか？'))) {
      store.setTeam(app.key, t);
      toast('共有された構築を読み込みました');
    }
    history.replaceState(null, '', '#/team');
  }
  draw(app, root);
}

function draw(app, root) {
  const db = app.db;
  const team = store.getTeam(app.key);
  const set = (next) => {
    store.setTeam(app.key, normalizeTeam(next));
    draw(app, root);
  };
  const battlers = team.map((m) => (m ? memberBattler(db, m) : null));
  if (ui.editing != null && !team[ui.editing] && ui.editing !== 'new') ui.editing = null;

  mount(root, 
    h('section', { class: 'page-head row' },
      h('h1', {}, `構築（${formatLabel(db)}）`),
      h('span', { class: 'spacer' }),
      teamActions(app, team, set, root),
    ),
    warnings(db, team),
    h('div', { class: 'slots' }, team.map((m, i) => slot(app, team, i, set))),
    ui.editing != null && team[ui.editing] ? editor(app, team, ui.editing, set) : null,
    analysisTabs(app, team, battlers, set, root),
  );
}

// ---------- 枠 ----------

function slot(app, team, i, set) {
  const db = app.db;
  const m = team[i];
  if (!m) {
    return h('div', { class: 'slot empty' },
      h('span', { class: 'slot-num' }, i + 1),
      pokemonCombo(db, {
        placeholder: 'ポケモンを入れる',
        onPick: (id) => {
          if (!id) return;
          if (team.some((x) => x?.id === id)) return toast('もう入っています');
          const next = team.slice();
          next[i] = defaultMember(db, id, team);
          set(next);
        },
      }),
    );
  }
  const b = memberBattler(db, m);
  const editing = ui.editing === i;
  return h('div', { class: `slot${editing ? ' editing' : ''}` },
    h('button', {
      type: 'button',
      class: 'slot-main',
      onclick: () => { ui.editing = editing ? null : i; set(team); },
    },
    h('div', { class: 'slot-head' },
      pokeIcon(db, m.id, m.item),
      h('span', { class: 'slot-name' }, b.name),
      typeBadges(b.types, true),
    ),
    h('div', { class: 'slot-sub muted' }, [m.item && jaItem(db, m.item), jaAbility(db, b.ability)].filter(Boolean).join(' / ')),
    h('div', { class: 'slot-moves' }, m.moves.filter(Boolean).map((mv) => h('span', {}, jaMove(db, mv)))),
    h('div', { class: 'slot-stats muted' }, b.stats.join('-')),
    ),
    h('div', { class: 'slot-tools' },
      iconButton('edit', '編集', () => { ui.editing = editing ? null : i; set(team); }),
      iconButton('trash', '外す', () => {
        const next = team.slice();
        next[i] = null;
        if (ui.editing === i) ui.editing = null;
        set(next);
      }),
    ),
  );
}

// ---------- 編集 ----------

function editor(app, team, i, set) {
  const db = app.db;
  const m = team[i];
  const u = usageOf(db, m.id);
  const b = memberBattler(db, m);
  const form = battleForm(db, m.id, m.item);
  const update = (patch) => {
    const next = team.slice();
    next[i] = { ...m, ...patch };
    // メガストーンを外した・付けたときは、特性をそのフォルムに合わせる
    const f = battleForm(db, m.id, next[i].item);
    if (f && !f.mega && !db.dex[m.id].abilities.includes(next[i].ability)) next[i].ability = u.abilities[0]?.[0] ?? db.dex[m.id].abilities[0];
    set(next);
  };
  const allMoves = Object.keys(db.moves);
  const allItems = allUsed(db, 'items');
  const { total } = validateSpread(m.sp);

  const spInputs = STATS.map((s, k) =>
    h('label', { class: 'sp-field' },
      h('span', {}, STAT_JA[s]),
      h('input', {
        type: 'number', min: 0, max: SP_MAX, value: m.sp[k], inputmode: 'numeric',
        onchange: (e) => {
          const sp = m.sp.slice();
          sp[k] = Math.max(0, Math.min(SP_MAX, Number(e.target.value) || 0));
          update({ sp });
        },
      }),
      h('span', { class: 'sp-stat' }, b.stats[k]),
    ));

  const abilityChoices = form.mega ? form.abilities : db.dex[m.id].abilities;

  return h('section', { class: 'card editor' },
    h('div', { class: 'editor-head' },
      h('h2', {}, `${i + 1}. ${b.name}`),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', onclick: () => { const next = team.slice(); next[i] = defaultMember(db, m.id, team); set(next); } }, icon('wand'), 'よく使われる型'),
      iconButton('close', '閉じる', () => { ui.editing = null; set(team); }),
    ),
    h('div', { class: 'editor-grid' },
      field('ポケモン', pokemonCombo(db, {
        value: m.id,
        onPick: (id) => {
          if (!id || id === m.id) return;
          if (team.some((x) => x?.id === id)) return toast('もう入っています');
          const next = team.slice();
          next[i] = defaultMember(db, id, team.filter((_, k) => k !== i));
          set(next);
        },
      })),
      field('持ち物', nameCombo({ value: m.item, preferred: u.items, all: allItems, toJa: (x) => jaItem(db, x), placeholder: 'なし', onPick: (item) => update({ item }) })),
      field('特性', h('select', { onchange: (e) => update({ ability: e.target.value }), disabled: form.mega }, abilityChoices.map((a) => {
        const p = u.abilities.find(([x]) => x === a)?.[1];
        return h('option', { value: a, selected: a === b.ability }, `${jaAbility(db, a)}${p != null && !form.mega ? `（${p.toFixed(1)}%）` : ''}`);
      }))),
      field('性格', h('select', { onchange: (e) => update({ nature: e.target.value }) }, natureOptions(db, u, m.nature))),
    ),
    h('div', { class: 'moves-edit' }, [0, 1, 2, 3].map((k) =>
      field(`技${k + 1}`, nameCombo({
        value: m.moves[k],
        preferred: u.moves,
        all: allMoves,
        toJa: (x) => jaMove(db, x),
        placeholder: '-',
        onPick: (mv) => {
          const moves = m.moves.slice();
          moves[k] = mv;
          update({ moves });
        },
      }), moveInfo(db, m.moves[k])))),
    h('div', { class: 'sp-edit' },
      h('div', { class: 'sp-head' },
        h('span', {}, '能力ポイント'),
        h('span', { class: total > SP_TOTAL ? 'bad' : 'muted' }, `${total} / ${SP_TOTAL}`),
      ),
      h('div', { class: 'sp-grid' }, spInputs),
      h('div', { class: 'presets' },
        h('span', { class: 'muted small' }, 'よく使われる配分'),
        u.spreads.slice(0, 4).map(([p, sp]) => h('button', { class: 'chip-btn', type: 'button', onclick: () => update({ sp: sp.slice() }) }, `${sp.join('-')}（${p.toFixed(0)}%）`)),
      ),
      bulkBox(db, m, (sp) => update({ sp })),
    ),
  );
}

// 耐久調整のおすすめ（開いたときに計算する）
function bulkBox(db, m, apply) {
  const body = h('div', { class: 'bulk-body' });
  const box = h('details', { class: 'bulk' }, h('summary', { class: 'muted small' }, '耐久調整（上位30体の攻撃を1発耐える配分）'), body);
  box.addEventListener('toggle', () => {
    if (!box.open || body.childElementCount) return;
    const free = SP_TOTAL - m.sp[1] - m.sp[3] - m.sp[5];
    const plans = bulkPlans(db, m).sort((a, b) => b.reachable - a.reachable || a.cost - b.cost);
    const label = (sp) => STATS.map((s, i) => (i === 0 || i === 2 || i === 4) && sp[i] ? `${STAT_JA[s]}${sp[i]}` : '').filter(Boolean).join(' ') || '振らない';
    mount(body,
      h('p', { class: 'muted small' }, `こうげき・とくこう・すばやさと性格はそのままで、HP と ぼうぎょ・とくぼうを振り直します（残り${free}ポイント）。1発で倒されうる技だけを出しています。`),
      plans.length
        ? h('ul', { class: 'bulk-list' }, plans.map((p) => h('li', {},
          h('span', { class: 'bulk-what' }, `${jaPokemon(db, p.foe)}の${jaMove(db, p.move)}`, h('span', { class: 'muted small' }, ` いま${p.before.minPct.toFixed(0)}〜${p.before.maxPct.toFixed(0)}%`)),
          h('span', { class: 'bulk-sp' }, label(p.sp)),
          p.reachable
            ? h('button', { class: 'chip-btn', type: 'button', onclick: () => apply(p.sp) }, 'この配分にする')
            : h('span', { class: 'muted small' }, `あと${p.cost - free}ポイント`),
        )))
        : h('p', { class: 'muted small' }, '上位30体のよく使われる技で、1発で倒されるものはありません。'),
    );
  });
  return box;
}

const field = (label, control, extra) => h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control, extra ?? null);

function moveInfo(db, name) {
  const mv = name && moveData(db, name);
  if (!mv) return null;
  return h('span', { class: 'move-meta small' }, typeBadge(mv.type, true), mv.cat === 'Status' ? '変化' : `${mv.cat === 'Physical' ? '物理' : '特殊'} ${mv.power || '-'}`);
}

function natureOptions(db, u, current) {
  const pct = new Map(u.natures.map(([n, p]) => [n, p]));
  const names = [...u.natures.map(([n]) => n), ...Object.keys(NATURES).filter((n) => !pct.has(n))];
  return names.map((n) => {
    const [up, down] = NATURES[n] ?? [];
    return h('option', { value: n, selected: n === current },
      `${jaNature(db, n)}${up ? ` ${STAT_JA[up]}↑${STAT_JA[down]}↓` : ''}${pct.has(n) ? `（${pct.get(n).toFixed(1)}%）` : ''}`);
  });
}

// ---------- 注意 ----------

function warnings(db, team) {
  const list = [];
  const items = team.filter((m) => m?.item).map((m) => m.item);
  const dup = [...new Set(items.filter((x, i) => items.indexOf(x) !== i))];
  if (dup.length) list.push(`持ち物が重なっています: ${dup.map((i) => jaItem(db, i)).join('、')}`);
  const banned = team.filter((m) => m && db.megaRule && !canMega(db, m.id));
  if (banned.length) list.push(`メガシンカバトルでは使えません: ${banned.map((m) => jaPokemon(db, m.id)).join('、')}`);
  const megas = team.filter((m) => m && isMegaStone(db, m.id, m.item));
  if (megas.length > 1) list.push(`メガシンカは1試合に1体だけです: ${megas.map((m) => jaPokemon(db, m.id)).join('、')}`);
  for (const m of team) {
    if (m && !validateSpread(m.sp).ok) list.push(`${jaPokemon(db, m.id)} の能力ポイントが上限（合計${SP_TOTAL}・1つ${SP_MAX}まで）を超えています`);
  }
  return list.length ? h('ul', { class: 'warnings' }, list.map((t) => h('li', {}, t))) : null;
}

// ---------- 共有・保存 ----------

function teamActions(app, team, set, root) {
  const db = app.db;
  return h('div', { class: 'actions' },
    iconButton('share', '共有のリンクをコピー', async (e) => {
      const url = `${location.origin}${location.pathname}#/team?t=${encodeTeam(team)}`;
      try {
        await navigator.clipboard.writeText(url);
        const btn = e.currentTarget;
        btn.replaceChildren(icon('check'));
        setTimeout(() => btn.replaceChildren(icon('share')), 1500);
      } catch {
        prompt('共有のリンク', url);
      }
    }),
    iconButton('save', '保存', () => { if (saveTeam(app, team)) draw(app, root); }),
    iconButton('copy', '書き出し・取り込み', () => openExport(app, team, set)),
    savedMenu(app, set, root),
  );
}

function savedMenu(app, set, root) {
  const saved = store.getSaved(app.key);
  if (!saved.length) return null;
  return h('details', { class: 'saved' },
    h('summary', { class: 'btn' }, `保存した構築（${saved.length}）`),
    h('ul', { class: 'saved-list' }, saved.map((s, k) =>
      h('li', {},
        h('button', { type: 'button', class: 'saved-load', onclick: () => { ui.editing = null; set(s.team); toast(`${s.name} を読み込みました`); } },
          h('span', {}, s.name),
          h('span', { class: 'muted small' }, s.team.filter(Boolean).map((m) => jaPokemon(app.db, m.id)).join(' ')),
        ),
        iconButton('trash', '削除', () => {
          const list = store.getSaved(app.key);
          list.splice(k, 1);
          store.setSaved(app.key, list);
          draw(app, root);
        }),
      ))),
  );
}

function openExport(app, team, set) {
  const db = app.db;
  const sd = h('textarea', { class: 'export', rows: 12, spellcheck: 'false' });
  sd.value = toShowdown(db, team);
  const ja = h('textarea', { class: 'export', rows: 12, readonly: true });
  ja.value = toJapaneseText(db, team);
  const dlg = h('dialog', { class: 'dialog' },
    h('div', { class: 'dialog-head' }, h('h2', {}, '書き出し・取り込み'), iconButton('close', '閉じる', () => dlg.close())),
    h('h3', {}, 'Showdown 形式'),
    h('p', { class: 'muted small' }, '能力ポイントは、努力値（ポイント×8、上限252）として書き出します。貼り付けて「取り込む」で読み込めます。'),
    sd,
    h('div', { class: 'row' },
      h('button', { class: 'btn', type: 'button', onclick: () => copy(sd.value) }, 'コピー'),
      h('button', {
        class: 'btn primary', type: 'button',
        onclick: () => {
          const t = fromShowdown(db, sd.value);
          if (!t.some(Boolean)) return toast('読み込めるポケモンがありませんでした');
          ui.editing = null;
          set(t);
          dlg.close();
          toast('取り込みました');
        },
      }, '取り込む'),
    ),
    h('h3', {}, '日本語のメモ'),
    ja,
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => copy(ja.value) }, 'コピー')),
  );
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg);
  dlg.showModal();
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('コピーしました');
  } catch {
    toast('コピーできませんでした');
  }
}

// ---------- 分析 ----------

const TABS = [
  ['threats', '環境チェック'],
  ['mates', '相方の提案'],
  ['types', 'タイプ相性'],
  ['speed', 'すばやさ'],
  ['plan', '戦い方'],
  ['battle', '実戦'],
];

function analysisTabs(app, team, battlers, set, root) {
  const body = h('div', { class: 'tab-body' });
  const seg = h('div', { class: 'seg tabs' }, TABS.map(([k, label]) =>
    h('button', {
      type: 'button',
      class: ui.tab === k ? 'on' : '',
      onclick: () => { ui.tab = k; store.setPref('teamTab', k); draw(app, root); },
    }, label)));
  const live = battlers.filter(Boolean);
  if (!live.length && ui.tab !== 'mates') {
    body.append(
      h('p', { class: 'muted' }, 'ポケモンを入れると、環境への相性が出ます。'),
      h('a', { class: 'btn', href: '#/suggest' }, icon('spark'), '環境から6体を提案してもらう'),
    );
  } else if (ui.tab === 'threats') body.append(threatsView(app, battlers, root));
  else if (ui.tab === 'mates') body.append(matesView(app, team, set));
  else if (ui.tab === 'types') body.append(typesView(app, battlers));
  else if (ui.tab === 'plan') body.append(planView(app, battlers));
  else if (ui.tab === 'battle') body.append(battleView(app, team));
  else body.append(speedView(app, battlers));
  return h('section', { class: 'card analysis' }, seg, body);
}

function threatsView(app, battlers, root) {
  const db = app.db;
  const live = battlers.filter(Boolean);
  const report = threatReport(db, battlers, ui.threatN);
  // 対面に入れる支援（ねこだまし・このゆびとまれは入れない）
  const sup = supportNames({ ...teamSupport(db, battlers), fakeOut: false, redirect: false });
  const holes = report.filter((r) => r.best <= 0);
  const nSel = h('select', { onchange: (e) => { ui.threatN = Number(e.target.value); store.setPref('threatN', ui.threatN); draw(app, root); } },
    [20, 30, 50, 80].map((n) => h('option', { value: n, selected: n === ui.threatN }, `上位${n}体`)));

  return h('div', {},
    h('div', { class: 'row' },
      nSel,
      h('span', { class: 'muted small' }, `よく使われる型どうしで、先に倒せる方を有利としています${sup.length ? `（味方の${sup.join('・')}を入れて比べています）` : ''}`),
    ),
    holes.length
      ? h('div', { class: 'holes' },
        h('h3', {}, `勝てるメンバーがいない相手（${holes.length}）`),
        h('div', { class: 'mate-list' }, holes.map((r) => h('a', { class: 'mate bad', href: `#/p/${r.id}` }, h('span', { class: 'muted' }, r.pos), jaPokemon(db, r.id)))))
      : h('p', { class: 'good' }, `上位${ui.threatN}体のどれにも、有利なメンバーがいます。`),
    h('div', { class: 'table-wrap' },
      h('table', { class: 'mu-table' },
        h('thead', {}, h('tr', {},
          h('th', { class: 'sticky' }, '相手'),
          live.map((b) => h('th', { class: 'mu-col' }, b.name)),
        )),
        h('tbody', {}, report.map((r) =>
          h('tr', { class: r.best <= 0 ? 'hole' : '' },
            h('th', { class: 'sticky' },
              h('a', { href: `#/p/${r.id}` }, h('span', { class: 'muted small' }, `${r.pos} `), r.foe.name),
              h('div', {}, typeBadges(r.foe.types, true))),
            r.duels.map((d) => h('td', {
              class: `mu-cell ${scoreClass(d.score)}`,
              title: `与 ${jaMove(db, d.a.move) ?? '-'} ${d.a.minPct.toFixed(0)}〜${d.a.maxPct.toFixed(0)}% / 被 ${jaMove(db, d.b.move) ?? '-'} ${d.b.minPct.toFixed(0)}〜${d.b.maxPct.toFixed(0)}% / S ${d.speedA} vs ${d.speedB}`,
            },
            h('span', { class: 'mu-mark' }, scoreMark(d.score)),
            h('span', { class: 'mu-dmg' }, duelDamage(d)))),
          ))),
      ),
    ),
    h('p', { class: 'muted small' }, DUEL_LEGEND),
  );
}

function matesView(app, team, set) {
  const db = app.db;
  const full = team.every(Boolean);
  const list = suggestTeammates(db, team, { limit: 15 });
  return h('div', {},
    h('p', { class: 'muted small' }, '環境の上位100体から、上位40体への勝ち筋が増える・弱点を受けられる・一緒に使われることが多い順に出しています。'),
    h('ol', { class: 'mates' }, list.map((s) =>
      h('li', { class: 'mate-card' },
        h('div', { class: 'mate-head' },
          pokeIcon(db, s.id, s.battler.item),
          h('a', { href: `#/p/${s.id}`, class: 'mate-name' }, s.battler.name),
          typeBadges(s.battler.types, true),
          h('span', { class: 'muted small' }, `${db.rankOf.get(s.id)?.pos}位`),
          h('span', { class: 'spacer' }),
          full ? null : iconButton('plus', '構築に入れる', () => {
            const next = team.slice();
            const k = next.findIndex((m) => !m);
            next[k] = defaultMember(db, s.id, team);
            set(next);
            toast(`${s.battler.name} を入れました`);
          }, 'add-btn'),
        ),
        h('div', { class: 'reasons' },
          s.newAnswers.length ? h('span', { class: 'reason' }, `勝てる相手が増える: ${s.newAnswers.slice(0, 5).map((id) => jaPokemon(db, id)).join('、')}${s.newAnswers.length > 5 ? ` ほか${s.newAnswers.length - 5}体` : ''}`) : null,
          s.covers.length ? h('span', { class: 'reason' }, '弱点を受ける: ', s.covers.map((t) => typeBadge(t, true))) : null,
          s.adds.length ? h('span', { class: 'reason bad' }, '弱点が重なる: ', s.adds.map((t) => typeBadge(t, true))) : null,
          s.paired.length ? h('span', { class: 'reason' }, `よく組まれる: ${s.paired.map((id) => jaPokemon(db, id)).join('、')}`) : null,
          h('span', { class: 'reason muted' }, `型: ${[s.battler.item && jaItem(db, s.battler.item), jaAbility(db, s.battler.ability)].filter(Boolean).join(' / ')}`),
        ),
      ))),
  );
}

function typesView(app, battlers) {
  const db = app.db;
  const live = battlers.filter(Boolean);
  const def = defenseTable(live);
  const off = offenseTable(db, live);
  const cell = (m) => {
    if (m == null) return h('td', {});
    const label = m === 0 ? '0' : m === 0.25 ? '¼' : m === 0.5 ? '½' : m === 1 ? '' : m === 2 ? '2' : '4';
    return h('td', { class: `tc tc-${String(m).replace('.', '_')}` }, label);
  };
  return h('div', {},
    h('h3', {}, '受けるタイプ相性'),
    h('div', { class: 'table-wrap' },
      h('table', { class: 'type-table' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), live.map((b) => h('th', {}, b.name)), h('th', {}, '弱'), h('th', {}, '耐'))),
        h('tbody', {}, def.map((r) => h('tr', { class: r.danger === 2 ? 'danger' : '' },
          h('th', {}, typeBadge(r.type, true)),
          r.mults.map(cell),
          h('td', { class: r.weak >= 2 ? 'bad num' : 'num' }, r.weak),
          h('td', { class: 'num' }, r.resist),
        ))),
      ),
    ),
    h('h3', {}, '攻撃技の範囲（ばつぐんを取れるタイプ）'),
    h('div', { class: 'cover' }, off.map((r) =>
      h('span', { class: `cover-item ${r.best > 1 ? 'ok' : 'ng'}`, title: r.who.map((id) => jaPokemon(db, id)).join('、') || 'なし' },
        typeBadge(r.type, true), r.best > 1 ? `${r.who.length}` : '—'))),
    h('p', { class: 'muted small' }, '数字は、ばつぐんを取れるメンバーの数。—は、ばつぐんを取れる技がないタイプ。'),
    h('p', { class: 'muted small' }, `弱点が2体以上で、半減以下がいないタイプを強調しています（${def.filter((r) => r.danger === 2).map((r) => TYPE_JA[r.type]).join('・') || 'なし'}）。`),
  );
}

// 基本選出と戦い方
function planView(app, battlers) {
  const db = app.db;
  const p = basicPlan(db, battlers, (m) => jaMove(db, m));
  if (!p) return h('p', { class: 'muted' }, 'ポケモンを入れると、戦い方が出ます。');
  return h('div', {},
    h('p', { class: 'muted small' }, `環境の上位${p.n}体を相手に、一番勝ち筋が多い選び方（${db.doubles ? '4体' : '3体'}）を基本選出とし、場を作る役を先発にしています。相手によって変えてください。`),
    h('div', { class: 'plan-members' }, p.members.map((b) =>
      h('span', { class: `plan-mon${p.lead.includes(b) ? ' lead' : ''}` }, pokeIcon(db, b.id, b.item), b.name))),
    h('ul', { class: 'plan-lines' }, p.plan.map((t) => h('li', {}, t))),
    h('p', { class: 'muted small' }, `この${p.members.length}体で、上位${p.n}体のうち${p.answers}体に有利なメンバーがいます。`),
  );
}

function speedView(app, battlers) {
  const db = app.db;
  const rows = speedList(db, battlers, 40);
  return h('div', {},
    h('p', { class: 'muted small' }, '環境の上位40体は、よく使われる性格と能力ポイントで計算しています。こだわりスカーフは1.5倍。'),
    h('ol', { class: 'speed-list' }, rows.map((r) =>
      h('li', { class: r.mine ? 'mine' : '' },
        h('span', { class: 'num speed' }, r.speed),
        h('span', {}, jaPokemon(db, r.title)),
        r.scarf ? h('span', { class: 'tag' }, 'スカーフ') : null,
        r.mine ? h('span', { class: 'tag mine-tag' }, '自分') : h('span', { class: 'muted small' }, `${r.pos}位`),
      ))),
  );
}

// ---------- 実戦（公開リプレイの集計） ----------

const FOES = 8;

function battleView(app, team) {
  const db = app.db;
  const box = h('div', {}, h('p', { class: 'muted' }, '読み込み中…'));
  if (!db.doubles || db.megaRule) {
    mount(box, h('p', { class: 'muted' }, 'ふつうのダブルだけの集計です。'));
    return box;
  }
  loadBattleStats().then((data) => {
    if (!data) return mount(box, h('p', { class: 'muted' }, '集計のデータがありません。'));
    const o = teamOutlook(db, data, team);
    const points = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}`;
    const foe = (f) => h('li', { class: 'card stat-card' },
      h('div', { class: 'stat-link' }, pokeIcon(db, f.id, f.stone),
        h('span', { class: 'stat-main' },
          h('span', { class: 'stat-name' }, battleName(db, f)),
          h('span', { class: 'muted small' }, `見込み ${points(f.edge)}ポイント・使用 ${whole(f.use)}`))),
      h('ul', { class: 'battle-members small' }, f.members.slice().sort((a, b) => a.z - b.z).map((m) => h('li', {},
        h('span', {}, battleName(db, m)), h('span', { class: m.verdict }, whole(m.rate)), h('span', { class: 'muted' }, `予想${whole(m.expected)}・${m.n}試合`)))));
    const good = o.foes.filter((f) => f.edge > 0).reverse();
    const bad = o.foes.filter((f) => f.edge < 0);
    const section = (title, items) => [h('h3', {}, title), items.length ? h('ol', { class: 'suggest-list' }, items.slice(0, FOES).map(foe)) : h('p', { class: 'muted small' }, '件数が足りません。')];
    mount(box,
      h('p', { class: 'muted small' }, `Pokémon Showdown の公開リプレイ${data.battles}試合（レギュレーション ${data.regulation}・${data.from.slice(5).replace('-', '/')}〜${data.to.slice(5).replace('-', '/')}）の集計から。`),
      h('p', {}, '環境全体への相性の見込み ', h('strong', {}, `${points(o.edge)}ポイント`), h('span', { class: 'muted small' }, `（6体のうち${o.known}体が集計にある）`)),
      h('ul', { class: 'muted small notes' },
        h('li', {}, '同じ腕の相手に、勝率が50%からどれだけ動くかの目安。大会の構築では、上位1割が+1.1以上、下位1割が−1.2以下'),
        h('li', {}, 'ポケモンどうしの相性を足し合わせて、小さめに見積もった値。技や持ち物の違い、選出の仕方は入らない'),
      ),
      o.leads.length ? [h('h3', {}, 'この6体でよく使われる先発'), h('ol', { class: 'suggest-list' }, o.leads.slice(0, 6).map((l) => h('li', { class: 'card stat-card' },
        h('div', { class: 'combo-mons' }, l.ids.map((id) => h('span', { class: 'combo-mon' }, pokeIcon(db, id), h('span', {}, jaPokemon(db, id))))), battleLine(l))))] : null,
      section('苦手な相手', bad),
      section('得意な相手', good),
    );
  });
  return box;
}
