/**
 * Run the parser over the installed systems' compendiums and report what would be automated.
 *
 *   node tools/coverage.mjs <dump folder> [--list certain|uncertain] [--only <text>] [--rank <n>]
 *
 * --rank reads spells as if cast at that rank, which is how to check heightened entries.
 *
 * The dump folder holds one JSON array of items per pack, named "<system>.<pack>.json".
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildPlan } from '../scripts/plan.js';

const [dir, ...args] = process.argv.slice(2);
if (!dir) throw new Error('Usage: node tools/coverage.mjs <dump folder> [--list certain|uncertain] [--only text]');
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const list = option('--list');
const only = option('--only')?.toLowerCase();
const rank = Number(option('--rank')) || 0;
const load = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));

const describe = (g) => `${g.trigger}${g.outcomes ? `[${g.outcomes.map((o) => o.replace('critical', 'crit')).join('/')}]` : ''} ${g.recipient} ${g.certain ? 'AUTO' : `ask:${g.reason}`} ${g.kind === 'effect' ? `«${g.name}»` : `${g.slug}${g.value ? ` ${g.value}` : ''}`}${g.duration ? ` ${g.duration.formula ?? g.duration.value} ${g.duration.unit}${g.duration.anchor ? `@${g.duration.anchor}-${g.duration.edge}` : ''}` : ''}`;

for (const system of ['pf2e', 'sf2e']) {
  const effects = new Map();
  for (const pack of ['spell-effects', 'equipment-effects', 'other-effects', 'feat-effects']) {
    for (const e of load(`${system}.${pack}.json`)) effects.set(e._id, e);
  }
  const resolve = (uuid) => effects.get(uuid.split('.').at(-1)) ?? null;
  const conditions = new Map(load(`${system}.conditions.json`).map((c) => [c._id, c.system.slug]));
  const conditionSlug = (uuid) => conditions.get(uuid.split('.').at(-1)) ?? null;
  for (const pack of ['spells', 'equipment']) {
    const totals = { items: 0, withGrants: 0, automatic: 0, partial: 0, buttonsOnly: 0 };
    for (const item of load(`${system}.${pack}.json`)) {
      totals.items += 1;
      const plan = buildPlan(item, { resolve, conditionSlug, rank: Math.max(rank, item.system.level?.value ?? 0) });
      if (!plan.grants.length) continue;
      totals.withGrants += 1;
      const sure = plan.grants.filter((g) => g.certain).length;
      totals[sure === plan.grants.length ? 'automatic' : sure ? 'partial' : 'buttonsOnly'] += 1;
      if (list && (!only || item.name.toLowerCase().includes(only)) && plan.grants.some((g) => (list === 'certain' ? g.certain : !g.certain))) {
        console.log(`${system} ${item.type} ${item.name} <${item.system.target?.value ?? item.system.category ?? ''}>\n    ${plan.grants.map(describe).join('\n    ')}`);
      }
    }
    if (!list) console.log(system, pack, totals);
  }
}
