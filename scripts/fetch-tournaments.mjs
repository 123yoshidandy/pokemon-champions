#!/usr/bin/env node
// 実際の大会（Limitless の公開 API）の構築を取得し、次の2つに書き出す。参加者の名前・ID・国は書き出さない。
//   data/tournament-teams.json    新しい20大会の上位の構築（技・性格まで）。強い候補の相手と、大会の画面に使う
//   data/tournament-results.json  全参加者の順位・戦績・6体と持ち物。大会の画面の集計に使う。同じ規定の間は積み上げる
//
// 使い方: node scripts/fetch-tournaments.mjs [--raw <dir>]
//   --raw <dir>  順位表の生の JSON を <dir> に残す（あれば、取り直さずにそこから読む）。
//                参加者の名前を含むので、リポジトリの外を指定する

import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NATURES } from '../js/stats.js';
import { encodeResults, decodeResults } from '../js/results.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const OUT = path.join(DATA, 'tournament-teams.json');
const RESULTS = path.join(DATA, 'tournament-results.json');
const SOURCE = 'https://play.limitlesstcg.com/';
const API = 'https://play.limitlesstcg.com/api';
const PAGE = 'https://play.limitlesstcg.com/tournament';
const UA = 'champions-team-fetcher';
// 主催者の有志の大会なので、1本ずつ間を空けて取る
const REQUEST_INTERVAL_MS = 2000;
const MAX_CONSECUTIVE_FAILURES = 3;
const MIN_PLAYERS = 32;
const MAX_TOURNAMENTS = 20;
const TOP_PLACING = 8;
// 開始からこの時間がたっていない大会は、終わっていないかもしれないので、まだ取らない
const MIN_AGE_HOURS = 18;

// ---------- 規定の判定 ----------

// 大会名の「M-D」「M/D」、なければ format の欄（あてにならないので、大会名を先にする）
const explicitRegulation = (t) => {
  const m = String(t.name).normalize('NFKC').match(/(?<![A-Za-z])([MN])\s*[-/‐–—]\s*([A-Z])(?![A-Za-z])/i);
  if (m) return `${m[1]}-${m[2]}`.toUpperCase();
  return null;
};
const formatRegulation = (t) => (/^[MN]-[A-Z]$/.test(t.format ?? '') ? t.format : null);

// 「MD」のように区切りがない書き方は、ほかの大会で使われている規定だけを認める（ふつうの単語と区別するため）
export function regulationOf(t, known) {
  const named = explicitRegulation(t);
  if (named) return named;
  for (const m of String(t.name).normalize('NFKC').matchAll(/(?<![A-Za-z])([MN])([A-Z])(?![A-Za-z])/g)) {
    if (known.has(`${m[1]}-${m[2]}`)) return `${m[1]}-${m[2]}`;
  }
  return formatRegulation(t);
}

// 今の規定（2件以上の大会にある中で、一番新しいもの。1件だけのものは、書き間違いかもしれないので見ない）
export function currentRegulation(list) {
  const count = new Map();
  for (const t of list) {
    const reg = explicitRegulation(t) ?? formatRegulation(t);
    if (reg) count.set(reg, (count.get(reg) ?? 0) + 1);
  }
  return [...count].filter(([, n]) => n >= 2).map(([reg]) => reg).sort().at(-1) ?? null;
}

// 使えるポケモンや構築の組み方を縛った大会
const RESTRICTED = /off[\s-]*meta|mono|underdog|ban[\s-]*list|banned|themed|restricted|under[\s-]*used|little cup|\bdraft\b|\bno[\s-]*mega|\b(uu|ru|nu)\b/i;

// 使う大会を、新しい順に
export function selectTournaments(list, { now = Date.now() } = {}) {
  const regulation = currentRegulation(list);
  if (!regulation) return { regulation: null, tournaments: [] };
  const known = new Set([regulation]);
  const tournaments = list
    .filter((t) => t.players >= MIN_PLAYERS && regulationOf(t, known) === regulation)
    .filter((t) => !RESTRICTED.test(String(t.name).normalize('NFKC')))
    .filter((t) => now - Date.parse(t.date) >= MIN_AGE_HOURS * 3600e3)
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
    .slice(0, MAX_TOURNAMENTS);
  return { regulation, tournaments };
}

// ---------- 構築を、こちらの形にする ----------

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// 図鑑の id と形が違うもの（すがたの指定がないときは、使えるすがたにする）
export const SPECIES_ALIASES = { floette: 'floetteeternal', vivillon: 'vivillonfancy', maushold: 'mausholdfour' };

/** 名前を引く表。items は、知っている持ち物の名前の一覧 */
export function makeLookup({ dex, moves, items }) {
  const species = new Map(Object.entries(dex).flatMap(([id, d]) => [[norm(d.name), id], [id, id]]));
  return {
    dex,
    species,
    moves: new Map(Object.keys(moves).map((m) => [norm(m), m])),
    items: new Map(items.map((i) => [norm(i), i])),
  };
}

const speciesOf = (lookup, raw) => {
  const key = norm(raw.id);
  return lookup.species.get(key) ?? lookup.species.get(SPECIES_ALIASES[key]) ?? lookup.species.get(norm(raw.name));
};
const itemOf = (lookup, raw) => lookup.items.get(norm(raw.item)) ?? String(raw.item ?? '').trim();

// 1体分。図鑑にない種族や技があれば { error }
function convertMember(lookup, raw) {
  const id = speciesOf(lookup, raw);
  if (!id) return { error: `種族 ${raw.name ?? raw.id}` };
  const moves = [];
  for (const name of (raw.attacks ?? []).filter(Boolean).slice(0, 4)) {
    const move = lookup.moves.get(norm(name));
    if (!move) return { error: `技 ${name}` };
    moves.push(move);
  }
  if (!moves.length) return { error: '技がない' };
  // 特性は、そのすがたにあるものだけ。性格も、ない名前は空にする（相手にするときに、使用率から補う）
  const ability = lookup.dex[id].abilities.find((a) => norm(a) === norm(raw.ability)) ?? '';
  const nature = Object.keys(NATURES).find((n) => norm(n) === norm(raw.nature)) ?? '';
  const item = itemOf(lookup, raw);
  return { member: { id, item, ability, nature, moves } };
}

// 順位表から、上位の構築を取り出す。skipped は、飛ばした理由ごとの件数
export function topTeams(lookup, standings) {
  const teams = [];
  const skipped = {};
  const skip = (why) => { skipped[why] = (skipped[why] ?? 0) + 1; };
  const top = standings.filter((p) => p.placing >= 1 && p.placing <= TOP_PLACING).sort((a, b) => a.placing - b.placing);
  for (const p of top) {
    if (p.drop != null) { skip('途中で棄権'); continue; }
    if (p.decklist?.length !== 6) { skip('6体そろわない'); continue; }
    const members = p.decklist.map((m) => convertMember(lookup, m));
    const error = members.find((m) => m.error)?.error;
    if (error) { skip(error); continue; }
    if (new Set(members.map((m) => lookup.dex[m.member.id].base)).size !== 6) { skip('種族の重なり'); continue; }
    const { wins = 0, losses = 0, ties = 0 } = p.record ?? {};
    teams.push({ placing: p.placing, record: { wins, losses, ties }, team: members.map((m) => m.member) });
  }
  return { teams, skipped };
}

// 順位表から、全参加者の戦績と6体を取り出す。途中で棄権した人は、戦った分を数える。
// 1戦もしていない人、6体そろわない構築、図鑑にない種族がいる構築は除く
export function allEntries(lookup, standings) {
  const entries = [];
  for (const p of standings) {
    const { wins = 0, losses = 0 } = p.record ?? {};
    if (!(wins + losses) || p.decklist?.length !== 6) continue;
    const team = p.decklist.map((m) => [speciesOf(lookup, m), itemOf(lookup, m)]);
    if (team.some(([id]) => !id)) continue;
    entries.push({ placing: p.placing ?? 0, wins, losses, team });
  }
  return entries;
}

// ---------- 通信 ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// やり直すのは 429 と 5xx だけ（Retry-After があれば従う）
async function fetchJSON(url, tries = 3) {
  for (let i = 1; ; i++) {
    let res;
    try {
      res = await fetch(url, { headers: { 'user-agent': UA } });
    } finally {
      await sleep(REQUEST_INTERVAL_MS);
    }
    if (res.ok) return await res.json();
    if (!(res.status === 429 || res.status >= 500) || i >= tries) throw new Error(`${url}: HTTP ${res.status}`);
    const retryAfter = Number(res.headers.get('retry-after'));
    await sleep(retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** i);
  }
}

const readJSON = async (file, fallback) => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if (fallback === undefined) throw e;
    return fallback;
  }
};

async function loadLookup() {
  const [dex, moves, names, doubles, singles] = await Promise.all(
    ['pokedex.json', 'moves.json', 'names-ja.json', 'doubles.json', 'singles.json'].map((f) => readJSON(path.join(DATA, f))),
  );
  const items = new Set(Object.keys(names.items));
  for (const fmt of [doubles, singles]) for (const u of Object.values(fmt.usage)) for (const [i] of u.items) items.add(i);
  return makeLookup({ dex, moves, items: [...items] });
}

async function main() {
  const args = process.argv.slice(2);
  const rawDir = args.includes('--raw') ? args[args.indexOf('--raw') + 1] : null;
  if (rawDir) await mkdir(rawDir, { recursive: true });
  const lookup = await loadLookup();
  const prev = await readJSON(OUT, { tournaments: [] });
  // 終わった大会は変わらないので、前に取ったものはそのまま使う
  const have = new Map(prev.tournaments.map((t) => [t.url, t]));

  const list = await fetchJSON(`${API}/tournaments?game=VGC&limit=200`);
  const { regulation, tournaments } = selectTournaments(list);
  if (!tournaments.length) {
    console.log(`使える大会がありません（規定: ${regulation ?? '不明'}）。前のファイルを残します`);
    return;
  }
  console.log(`規定 ${regulation}: ${tournaments.length}大会`);

  // 実績は、同じ規定のものを積み上げる（規定が変わったら、新しい規定の大会だけになる）
  const prevResults = await readJSON(RESULTS, null);
  const results = new Map(prevResults?.regulation === regulation ? decodeResults(prevResults).tournaments.map((t) => [t.url, t]) : []);

  const out = [];
  let failures = 0;
  let fetched = 0;
  for (const t of tournaments) {
    const url = `${PAGE}/${t.id}/standings`;
    const old = have.get(url);
    if (old && results.has(url)) {
      out.push(old);
      continue;
    }
    // 片方のファイルにしかない大会は、順位表を読み直して、ない方だけを作る
    const rawFile = rawDir && path.join(rawDir, `${t.id.replace(/[^A-Za-z0-9_-]/g, '')}.json`);
    let standings = rawFile ? await readJSON(rawFile, null) : null;
    if (!standings) {
      try {
        standings = await fetchJSON(`${API}/tournaments/${encodeURIComponent(t.id)}/standings`);
        if (!Array.isArray(standings)) throw new Error(`${t.name}: 順位表の形が違います`);
        failures = 0;
        fetched++;
      } catch (e) {
        console.warn(`取れませんでした: ${e.message}`);
        if (++failures >= MAX_CONSECUTIVE_FAILURES) throw new Error(`${MAX_CONSECUTIVE_FAILURES}件続けて失敗したので打ち切ります。前のファイルを残します`);
        if (old) out.push(old);
        continue;
      }
      if (rawFile) await writeFile(rawFile, JSON.stringify(standings));
    }
    const head = { name: t.name, date: t.date, players: t.players, url };
    out.push(old ?? { ...head, ...topTeams(lookup, standings) });
    if (!results.has(url)) results.set(url, { ...head, entries: allEntries(lookup, standings) });
  }
  console.log(`順位表を取得: ${fetched}件`);

  const count = out.reduce((n, t) => n + t.teams.length, 0);
  if (count) {
    const skipped = {};
    for (const t of out) for (const [why, n] of Object.entries(t.skipped)) skipped[why] = (skipped[why] ?? 0) + n;
    console.log(`上位の構築: ${out.length}大会・${count}構築`);
    console.log('飛ばした構築:', JSON.stringify(skipped));
    await writeJSON(OUT, { source: SOURCE, regulation, tournaments: out });
  } else console.log('使える上位の構築がありません。前のファイルを残します');

  const all = [...results.values()].sort((a, b) => b.date.localeCompare(a.date) || a.url.localeCompare(b.url));
  const total = all.reduce((n, t) => n + t.entries.length, 0);
  if (total) {
    console.log(`実績: ${all.length}大会・${total}構築`);
    await writeJSON(RESULTS, encodeResults({ source: SOURCE, regulation, tournaments: all }));
  }
}

// 書きかけのファイルを残さないように、別の名前に書いてから置き換える
const writeJSON = async (file, obj) => {
  await writeFile(`${file}.tmp`, JSON.stringify(obj) + '\n');
  await rename(`${file}.tmp`, file);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
