/**
 * Decides what a spell or item applies, when, and to whom. Works on plain source data; the caller
 * supplies `resolve`, which returns an effect item's source for a compendium UUID.
 */
import { OVERRIDES } from './overrides.js';
import {
  changesResults, heightenedDuration, heightenedTargets, outcomesFromName, parseDescription, parseTargets, slugify, variantRank,
} from './parser.js';

const FAILED = ['failure', 'criticalFailure'];
const HIT = ['success', 'criticalSuccess'];

/** Consumables that do nothing to the person using them up. */
const NOT_SELF_USED = new Set(['ammo', 'catalyst', 'poison', 'scroll', 'snare', 'spell-gem', 'wand']);

const rulesOf = (effect) => effect?.system?.rules ?? [];

/**
 * The save an item calls for. When the text first lists what a success does and only then mentions a
 * save, those degrees are of an attack, and the save is about something later.
 */
function itemSave(html) {
  const check = /@Check\[(?:type:)?(fortitude|reflex|will)\b/i.exec(html);
  const before = html.slice(0, check?.index ?? 0);
  const ofAttack = /<strong>\s*(?:Critical )?Success\b/i.test(before) && !/<strong>\s*(?:Critical )?Failure\b/i.test(before);
  return check && !ofAttack ? check[1].toLowerCase() : null;
}

/**
 * The saves a text asks for. `critical` marks the ones that only follow a critical hit, and `dc` is null
 * where the text leaves the DC to the user's own statistics.
 */
export function listChecks(html) {
  return [...String(html ?? '').matchAll(/@Check\[(?:type:)?(fortitude|reflex|will)\b([^\]]*)\]/gi)].map((m) => {
    const sentence = html.slice(0, m.index).split(/<\/?(?:p|li|hr|br)\b[^>]*>|[.;]\s/i).pop();
    const field = (name) => new RegExp(`\\|${name}:([^|]*)`, 'i').exec(m[2])?.[1] ?? '';
    return {
      save: m[1].toLowerCase(),
      dc: Number(field('dc')) || null,
      label: field('name') || null,
      critical: /\bcritical(?:ly)? hit\b/i.test(sentence),
      traits: field('traits').split(',').map((t) => t.trim()).filter(Boolean),
      options: field('options').split(',').map((t) => t.trim()).filter(Boolean),
    };
  });
}

/** The save that follows a hit or critical hit, or null when that result calls for none. */
export function checkAfterHit(checks, outcome) {
  if (!HIT.includes(outcome)) return null;
  return (outcome === 'criticalSuccess' && checks.find((c) => c.critical)) || checks.find((c) => !c.critical) || null;
}

/** Conditions an effect item already brings with it. */
function grantedConditions(effect, conditionSlug) {
  return rulesOf(effect)
    .filter((r) => r.key === 'GrantItem' && /\.condition(?:item)?s\./.test(r.uuid ?? ''))
    .map((r) => conditionSlug(r.uuid))
    .filter(Boolean);
}

const OUTCOME_LABEL = /Degree\.Check\.(criticalSuccess|success|failure|criticalFailure)$/;
const KEBAB = {
  'critical-success': 'criticalSuccess', success: 'success', failure: 'failure', 'critical-failure': 'criticalFailure',
};

/** The degree of success a ChoiceSet entry stands for, or null when the choice is about something else. */
export const choiceOutcome = (choice) => OUTCOME_LABEL.exec(choice?.label ?? '')?.[1] ?? KEBAB[choice?.value] ?? null;

/** Outcomes offered by an effect's own "Degree of Success" choice, if it has one. */
function outcomeChoices(effect) {
  for (const rule of rulesOf(effect)) {
    if (rule.key !== 'ChoiceSet' || !Array.isArray(rule.choices) || !rule.choices.length) continue;
    const found = rule.choices.map(choiceOutcome);
    if (found.every(Boolean)) return found;
  }
  return null;
}

/**
 * Is this effect a boon? A save or attack spell that links one is rewarding its caster (Death Knell,
 * Sepulchral Mask), so it must not land on whoever failed the save.
 */
export function isBeneficial(effect) {
  let good = false;
  for (const r of rulesOf(effect)) {
    const value = typeof r.value === 'object' ? null : String(r.value ?? '');
    if (r.key === 'ChoiceSet' && Array.isArray(r.choices) && r.choices.some((c) => Number(c.value) < 0)) return false;
    if (r.key === 'Weakness' || r.key === 'LoseHitPoints') return false;
    if (r.key === 'GrantItem' && /\.condition(?:item)?s\./.test(r.uuid ?? '')) return false;
    if (r.key === 'RollTwice' && r.keep === 'lower') return false;
    if (r.key === 'FlatModifier' && value) {
      if (/^\s*-|\*\s*-|-\s*\d/.test(value)) return false;
      good = true;
    }
    if (['Resistance', 'TempHP', 'FastHealing', 'BaseSpeed', 'Sense', 'TokenLight', 'Immunity', 'Strike'].includes(r.key)) good = true;
    if (r.key === 'RollTwice' && r.keep === 'higher') good = true;
  }
  return good;
}

const carriesAura = (effect) => rulesOf(effect).some((r) => r.key === 'Aura');

/** Does "Effect: Cheetah's Elixir (Lesser)" repeat what is in the brackets of the item's own name? */
const namesGrade = (name, item) => slugify(item.name).includes(slugify(/\(([^)]*)\)\s*$/.exec(name)?.[1]));

/** Split effect links that are variants of each other and keep the one that fits this rank or grade. */
function pickVariants(effects, { item, rank, heightened }) {
  const ranked = effects.map((g) => ({ g, at: outcomesFromName(g.name) ? null : variantRank(g.name, heightened) }));
  if (ranked.some((r) => r.at !== null)) {
    const best = ranked.filter((r) => r.at !== null && r.at <= rank).sort((a, b) => b.at - a.at)[0];
    return ranked.filter((r) => (best ? r === best || (r.at === null && !/^(?:spell )?effect: [^(]*$/i.test(r.g.name)) : r.at === null)).map((r) => r.g);
  }
  // "(Ice)", "(Earth)": one of several forms, even when only one of them has an effect item.
  if (effects.length < 2) {
    return effects.map((g) => (/\([^)]+\)\s*$/.test(g.name) && !outcomesFromName(g.name) && !namesGrade(g.name, item) ? { ...g, certain: false, reason: 'variant' } : g));
  }
  const plain = slugify(item.name.replace(/\s*\([^)]*\)\s*$/, ''));
  const exact = effects.filter((g) => [plain, slugify(item.name)].includes(slugify(g.name.replace(/^(?:spell )?effect:\s*/i, ''))));
  if (exact.length !== 1) {
    return effects.map((g) => (outcomesFromName(g.name) || g.on ? g : { ...g, certain: false, reason: 'variant' }));
  }
  return effects.map((g) => (g === exact[0] || outcomesFromName(g.name) ? g : { ...g, certain: false, reason: 'extra' }));
}

/**
 * @param {object} item  Item source data (spell, consumable, weapon, ...).
 * @param {object} context
 * @param {(uuid: string) => object|null} context.resolve
 * @param {number} [context.rank]                     Cast rank, for spells.
 * @param {(uuid: string) => string} [context.conditionSlug]
 * @returns {{grants: object[], targets: object, save: string|null}}
 */
export function buildPlan(item, { resolve, rank = 0, conditionSlug = () => null }) {
  const system = item.system ?? {};
  const slug = system.slug || slugify(item.name);
  const isSpell = item.type === 'spell';
  // "Sulfur Bomb (Lesser)" is covered by an entry for all its grades.
  const override = OVERRIDES[slug] ?? OVERRIDES[slugify(item.name)] ?? OVERRIDES[slugify(item.name.replace(/\s*\([^)]*\)\s*$/, ''))] ?? {};
  const parsed = parseDescription(system.description?.value, { duration: isSpell ? system.duration?.value : '', conditionSlug });
  const listed = parseTargets(isSpell ? system.target?.value : '');
  const reach = isSpell && !system.area && ['self', 'none'].includes(listed.type) ? heightenedTargets(parsed.heightened, rank) : null;
  const targets = reach ?? listed;
  const save = isSpell ? system.defense?.save?.statistic ?? null : itemSave(system.description?.value ?? '');
  const traits = system.traits?.value ?? [];
  const attack = isSpell && (traits.includes('attack') || system.defense?.passive?.statistic === 'ac');
  const bomb = item.type === 'weapon' && traits.includes('bomb');
  const ammo = item.type === 'ammo';
  const grants = [];

  const effectsOf = (list) => list.filter((g) => g.kind === 'effect' && resolve(g.uuid));
  const generalEffects = pickVariants(effectsOf(parsed.general), { item, rank, heightened: parsed.heightened });
  /** The results an effect item is meant for, by its name and its own choices; null when it does not say. */
  const ownOutcomes = (g) => {
    const named = outcomesFromName(g.name);
    return named && [...new Set([...named, ...(outcomeChoices(resolve(g.uuid)) ?? [])])];
  };
  /**
   * The effect items for one result. "Synesthesia (Failure)" also serves a critical failure when it
   * offers that choice itself, or when the text says "As failure, and ..." and nothing closer exists.
   */
  const linkedFor = (outcome, seen = []) => {
    const candidates = [...effectsOf(parsed.outcomes[outcome] ?? []), ...generalEffects.filter((g) => ownOutcomes(g))];
    const fits = candidates.filter((g) => ownOutcomes(g)?.includes(outcome) ?? true);
    const parent = parsed.refersTo[outcome];
    if (!parent || seen.includes(parent) || fits.some((g) => ownOutcomes(g))) return fits;
    return [...fits, ...linkedFor(parent, [...seen, outcome]).filter((g) => ownOutcomes(g))];
  };
  /** Bola Shot: "compare the attack roll to the target's Reflex DC". Only the table can. */
  const compared = (g) => { if (ammo) push(doubt(g, 'manual'), { trigger: 'strike', outcomes: HIT }); };
  const longer = isSpell ? heightenedDuration(parsed.heightened, rank) : null;
  const rewritten = isSpell && changesResults(parsed.heightened, rank);

  const doubt = (grant, reason) => ({ ...grant, certain: false, reason: grant.reason ?? reason });
  const push = (grant, rest) => {
    const effect = grant.kind === 'effect' ? resolve(grant.uuid) : null;
    // "Activate-Spatial Slice: ... on a critical hit" is about that one Strike, not about every hit.
    if (isSpell && !save && rest.trigger === 'save') grant = doubt(grant, 'conditional');
    if (rest.trigger === 'strike' && item.type === 'weapon' && !bomb && grant.activated) grant = doubt(grant, 'manual');
    // Ammunition works on whatever it hits, for good (Life Shot) or ill.
    if (effect && !ammo && ['save', 'attack', 'strike'].includes(rest.trigger) && isBeneficial(effect)) {
      rest = { ...rest, trigger: 'card', outcomes: null, recipient: 'self' };
      grant = { ...grant, certain: false, reason: 'benefit' };
    }
    const entry = {
      kind: grant.kind,
      uuid: grant.uuid ?? null,
      slug: grant.kind === 'condition' ? grant.slug : effect?.system?.slug ?? slugify(effect?.name),
      name: grant.kind === 'effect' ? effect.name : null,
      value: grant.value ?? null,
      duration: grant.kind === 'condition' ? grant.duration ?? null : null,
      recipient: 'target',
      outcomes: null,
      ...(grant.activated && !ammo ? { activated: true } : {}),
      certain: grant.certain !== false,
      reason: grant.reason ?? (grant.certain === false ? 'conditional' : null),
      ...rest,
    };
    // A heightened entry only changes what runs on the spell's own clock. A spell without a duration
    // entry has just the one its text gives ("The effects last for 2 rounds").
    const clock = grant.kind === 'effect' ? effect.system.duration : entry.duration;
    if (longer && clock && clock.unit !== 'unlimited' && !clock.anchor && (!system.duration?.value || parseSame(system.duration.value, clock))) {
      entry.duration = longer;
    }
    if (rewritten && entry.certain && grant.kind === 'condition' && ['save', 'attack'].includes(rest.trigger)) {
      entry.certain = false;
      entry.reason = 'heightened';
    }
    grants.push(entry);
  };

  // Degrees of success. A block under "Failure" may repeat a condition its effect item grants.
  const trigger = save ? 'save' : attack ? 'attack' : 'card';
  if (parsed.hasOutcomes) {
    const seenEffects = new Map();
    for (const [outcome, list] of Object.entries(parsed.outcomes)) {
      const linked = linkedFor(outcome);
      const covered = new Set(linked.flatMap((g) => grantedConditions(resolve(g.uuid), conditionSlug)));
      for (const g of linked) {
        const key = g.uuid;
        const existing = seenEffects.get(key);
        if (existing) {
          if (existing.outcomes && !existing.outcomes.includes(outcome)) existing.outcomes.push(outcome);
          continue;
        }
        push(trigger === 'card' ? doubt(g, 'manual') : g, { trigger, outcomes: [outcome] });
        seenEffects.set(key, grants.at(-1));
      }
      for (const g of list) {
        if (g.kind !== 'condition' || covered.has(g.slug)) continue;
        push(trigger === 'card' ? doubt(g, 'manual') : g, { trigger, outcomes: [outcome] });
        if (trigger === 'card') compared(g);
      }
    }
    // "The target takes double damage, and you can pick a second debilitation": more of the same.
    if (parsed.outcomes.criticalFailure && !parsed.unaffected.includes('criticalFailure') && !grants.some((g) => g.outcomes?.includes('criticalFailure'))) {
      for (const g of linkedFor('failure').filter((x) => ownOutcomes(x))) push(doubt(g, trigger === 'card' ? 'manual' : 'partial'), { trigger, outcomes: ['criticalFailure'] });
    }
    const loose = generalEffects.filter((g) => !outcomesFromName(g.name) && !seenEffects.has(g.uuid));
    for (const g of loose) {
      const offered = outcomeChoices(resolve(g.uuid));
      if (trigger === 'card') { push(doubt(g, 'manual'), { trigger, recipient: 'self' }); continue; }
      const sure = offered ?? (trigger === 'attack' ? HIT : FAILED).filter((o) => !parsed.unaffected.includes(o));
      push(g, { trigger, outcomes: g.on ?? sure });
      if (!offered && trigger === 'save' && !g.on && parsed.outcomes.success && !parsed.unaffected.includes('success')) {
        push(doubt(g, 'partial'), { trigger, outcomes: ['success'] });
      }
      const covered = new Set(grantedConditions(resolve(g.uuid), conditionSlug));
      for (let i = grants.length - 1; i >= 0; i -= 1) {
        const other = grants[i];
        if (other.kind === 'condition' && covered.has(other.slug) && other.outcomes?.every((o) => (g.on ?? sure).includes(o))) grants.splice(i, 1);
      }
    }
    // A weapon can have both: "On a critical hit, ..." and a save with degrees of success.
    if (['weapon', 'equipment', 'ammo'].includes(item.type)) {
      for (const g of parsed.general) if (g.kind === 'condition' && g.on?.includes('criticalSuccess')) push(g, { trigger: 'strike', outcomes: g.on });
    }
  } else {
    const covered = new Set(generalEffects.flatMap((g) => grantedConditions(resolve(g.uuid), conditionSlug)));
    const conditions = parsed.general.filter((g) => g.kind === 'condition' && !covered.has(g.slug));
    for (const g of generalEffects) {
      if (g.on) push(g, { trigger: g.on.some((o) => FAILED.includes(o)) ? 'save' : isSpell ? 'attack' : 'strike', outcomes: g.on });
      else if (attack) push(g, { trigger: 'attack', outcomes: HIT });
      else if (bomb) push(g, { trigger: 'strike', outcomes: HIT });
      else if (ammo) {
        push(g, { trigger: 'strike', outcomes: HIT });
        push(doubt(g, 'manual'), { trigger: 'card' });
      }
      else if (isSpell && save) push(doubt(g, 'basic'), { trigger: 'save', outcomes: FAILED });
      else if (isSpell) push(g, castRecipient(resolve(g.uuid), targets, system));
      else if (item.type === 'consumable' && !NOT_SELF_USED.has(system.category)) push(save ? doubt(g, 'save') : g, { trigger: 'use', recipient: 'self' });
      else push(doubt(g, 'manual'), { trigger: 'card', recipient: 'self' });
    }
    for (const g of conditions) {
      if (g.on) push(g, { trigger: g.on.some((o) => FAILED.includes(o)) ? 'save' : isSpell ? 'attack' : 'strike', outcomes: g.on });
      else if (isSpell && !generalEffects.length) push(doubt(g, 'manual'), { trigger: attack ? 'attack' : save ? 'save' : 'cast', outcomes: attack ? HIT : save ? FAILED : null });
    }
  }

  for (const g of parsed.specialization) if (g.kind === 'condition') push(g, { trigger: 'save', outcomes: ['criticalFailure'] });

  if (override.dropConditions) grants.splice(0, grants.length, ...grants.filter((g) => g.kind !== 'condition'));
  for (const g of grants) {
    if (g.kind !== 'effect') continue;
    if (override.recipient) g.recipient = override.recipient;
    if (override.trigger) { g.trigger = override.trigger; g.outcomes = override.outcomes ?? null; }
    if ('certain' in override) { g.certain = override.certain; g.reason = override.certain ? null : g.reason ?? 'manual'; }
  }
  for (const g of grants) {
    if (g.kind === 'condition') {
      const exact = g.outcomes?.map((o) => override.durations?.[`${o}:${g.slug}`]).find(Boolean);
      const lasting = override.durations?.[g.slug] === null; // What was read is not how long it lasts.
      g.duration = lasting ? null : exact ?? g.duration ?? override.durations?.[g.slug] ?? null;
    }
    if (override.others) g.others = true;
    if (override.ask === true || (g.kind === 'condition' && override.ask?.includes(g.slug))) { g.certain = false; g.reason ??= 'manual'; }
  }
  // The runes named Invisibility and Nightmare are not the spells.
  const added = (override.add ?? []).filter((a) => (isSpell ? a.trigger !== 'strike' : a.trigger));
  grants.splice(0, grants.length, ...grants.filter((g) => !(g.kind === 'condition' && added.some((a) => a.slug === g.slug))));
  for (const { slug: name, value, duration, ...rest } of added) {
    push({ kind: 'condition', certain: true, slug: name, value, duration }, { trigger: 'cast', recipient: targets.type === 'self' || targets.type === 'none' ? 'self' : 'target', ...rest });
  }

  const unique = new Map();
  for (const g of grants) {
    const key = [g.trigger, g.recipient, g.kind, g.kind === 'effect' ? g.uuid : g.slug, g.outcomes?.join('+') ?? '', g.value ?? '', g.reason === 'specialization' ? 'extra' : ''].join('|');
    const kept = unique.get(key);
    if (!kept || (g.certain && !kept.certain)) unique.set(key, g);
  }
  return { grants: [...unique.values()].map((g, i) => ({ id: `g${i}`, ...g })), targets, save, checks: isSpell ? [] : listChecks(system.description?.value) };
}

/** Who receives the effect of a spell that asks for no roll. */
function castRecipient(effect, targets, system) {
  const base = { trigger: 'cast', outcomes: null };
  if (targets.type === 'self' || targets.own) return { ...base, recipient: 'self' };
  if (carriesAura(effect) && (targets.type === 'none' || targets.max === Infinity)) return { ...base, recipient: 'self' };
  if (targets.type !== 'none') return { ...base, recipient: 'target' };
  if (system.area) return { ...base, recipient: 'area' };
  if (system.range?.value && !/^touch$/i.test(system.range.value)) return { ...base, recipient: 'self', certain: false, reason: 'range' };
  return { ...base, recipient: 'self' };
}

/** Does the effect item's duration match what the unheightened spell says? */
function parseSame(text, duration) {
  const m = /(\d+)\s*(round|minute|hour|day)/i.exec(text ?? '');
  return Boolean(m && duration && duration.unit === `${m[2].toLowerCase()}s` && duration.value === Number(m[1]));
}
