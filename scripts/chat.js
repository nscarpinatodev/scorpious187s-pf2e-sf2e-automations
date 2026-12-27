/**
 * Watches chat for casts, saves, attacks and used-up items, works out what each one applies, and has
 * exactly one client carry it out: the active GM, or the message's author when no GM is online.
 *
 * What happened is stored on the message under this module's flag:
 *   targets  token UUIDs the author had targeted when the message was made
 *   item     a small copy of a consumable, which may be gone by the time the message is processed
 *   riders   for weapons: copies of the loaded ammunition and upgrades, and the runes (see riders.js)
 *   plan     the grants shown on this card; `from` points at the rider a grant comes from, if any
 *   saves    saves that a hit calls for, offered as buttons
 *   results  one record per grant and creature: applied, immune, offered as a button, undone, ...
 */
import { CAST_OPTION, MODULE_ID } from './constants.js';
import { applyGrant, degreeIndex, localize, undoGrant } from './effects.js';
import { slugify } from './parser.js';
import { buildPlan, checkAfterHit } from './plan.js';
import { carriedItems, compendiumSlug, findRune, runeSlugs } from './riders.js';
import { isIgnored, setting } from './settings.js';

export const APPLY_QUERY = `${MODULE_ID}.apply`;
export const SAVE_QUERY = `${MODULE_ID}.save`;

const SUPPORTED_ITEMS = new Set(['spell', 'consumable', 'weapon', 'ammo', 'armor', 'shield', 'equipment', 'backpack']);
const systemFlags = (message) => message.flags?.[game.system.id] ?? {};
const moduleFlags = (message) => message.flags?.[MODULE_ID] ?? {};
const owns = (user, actor) => Boolean(user && actor && (user.isGM || actor.testUserPermission(user, 'OWNER')));

/* -------------------------------------------- */
/*  One thing at a time                         */
/* -------------------------------------------- */

/**
 * One queue per message author: a player's casts and rolls are handled in order, but a player who is
 * still answering a prompt does not hold up the rest of the table.
 */
const queues = new Map();
function enqueue(message, task) {
  const key = message.author?.id;
  const run = (queues.get(key) ?? Promise.resolve()).then(task);
  queues.set(key, run.catch((error) => {
    console.error(`${MODULE_ID} |`, error);
    ui.notifications.error(localize('Warn.Failed'));
  }));
  return run;
}

/** Is this the one client that should act on a message? */
const isResponsible = (message) => (game.users.activeGM ? game.users.activeGM.isSelf : message.author?.isSelf);

/* -------------------------------------------- */
/*  Reading messages                            */
/* -------------------------------------------- */

/** What kind of event a message records, or null when it is none of ours. */
export function classify(message) {
  const { origin, context } = systemFlags(message);
  // A save rolled from the text of a weapon or one of its runes names the attacker, but not the weapon.
  if (!origin?.uuid) return context?.type === 'saving-throw' && context.outcome && context.origin?.actor ? 'save' : null;
  if (context?.type === 'saving-throw') return context.outcome ? 'save' : null;
  if (context?.type === 'attack-roll' || context?.type === 'spell-attack-roll') {
    if (!context.outcome) return null;
    return origin.type === 'spell' ? 'attack' : 'strike';
  }
  if (message.rolls?.length && moduleFlags(message).event !== 'use') return null;
  if (origin.type === 'spell') return origin.rollOptions?.includes(CAST_OPTION) ? 'cast' : null;
  if (moduleFlags(message).event === 'use') return 'use';
  return SUPPORTED_ITEMS.has(origin.type) && origin.rollOptions && !context ? 'card' : null;
}

const isWeapon = (message) => ['weapon', 'melee'].includes(systemFlags(message).origin?.type);
/** Area Fire and Auto-Fire: nothing to apply yet, but their saves need to know what was fired. */
const isAreaFire = (message) => ['area-fire', 'auto-fire'].includes(systemFlags(message).context?.type);

/** What each weapon was last fired with: a reroll comes after the round has been used up. */
const lastRiders = new Map();

/** Runs for the author only, while their targets are known and a used-up item still exists. */
export function onPreCreateMessage(message) {
  const { origin, context } = systemFlags(message);
  if (!origin?.uuid || context?.type === 'saving-throw' || context?.type === 'damage-roll') return;
  const update = {};
  // Using a consumable posts a bare origin; showing its card posts one with roll options.
  if (origin.type === 'consumable' && !origin.rollOptions) {
    const item = fromUuidSync(origin.uuid);
    if (!item) return;
    update.event = 'use';
    update.item = snapshot(item);
  } else {
    // The last grenade or bomb may be off the sheet before anyone rolls against it.
    const thrown = origin.type === 'weapon' ? fromUuidSync(origin.uuid) : null;
    if (thrown?.system.traits?.value.includes('consumable')) update.item = snapshot(thrown);
    else if (!classify(message) && !isAreaFire(message)) return;
  }
  if (isWeapon(message)) {
    const riders = (context?.isReroll && lastRiders.get(origin.uuid)) || carriedItems(liveItem(message)).map((i) => ({ ...snapshot(i), rollOptions: i.getOriginData().rollOptions }));
    lastRiders.set(origin.uuid, riders);
    update.riders = riders; // Even when empty, or an earlier shot's ammunition would be taken for this one's.
  }
  update.targets = Array.from(game.user.targets, (t) => t.document.uuid);
  message.updateSource({ flags: { [MODULE_ID]: update } });
}

function snapshot(item) {
  const { slug, category, level, traits, description } = item.system;
  return {
    name: item.name,
    type: item.type,
    uuid: item.uuid,
    unidentified: isUnidentified(item),
    system: {
      slug, category, level: { value: level?.value ?? 1 }, traits: { value: [...(traits?.value ?? [])] },
      description: { value: item._source.system.description.value ?? description.value },
    },
  };
}

/** The item a message names, if it still exists. An NPC's attack stands for the weapon it was made from. */
function liveItem(message) {
  const { item } = message;
  return item?.type === 'melee' ? item.linkedWeapon ?? null : item ?? null;
}

/** The item behind a message. Scrolls and grenades can be gone, so fall back to an earlier card. */
function findItem(message) {
  const item = liveItem(message);
  if (item) return item;
  const { origin } = systemFlags(message);
  if (!origin?.uuid) return null;
  const own = moduleFlags(message).item;
  if (own) return own;
  const recent = game.messages.contents.slice(-100).reverse()
    .filter((m) => m.id !== message.id && systemFlags(m).origin?.uuid === origin.uuid);
  for (const other of recent) {
    const found = other.item ?? moduleFlags(other).item;
    if (found) return found;
  }
  return null;
}

/* -------------------------------------------- */
/*  Plans                                       */
/* -------------------------------------------- */

const conditionSlug = (uuid) => {
  const id = uuid.split('.').at(-1);
  for (const condition of game.pf2e.ConditionManager.conditions.values()) if (condition.id === id) return condition.slug;
  return null;
};

/** Works for live items and for the copies kept on messages. Only physical items can be unidentified. */
const isUnidentified = (item) => Boolean(item.unidentified) || item.isIdentified === false;

/** Build the plan for a live item, loading the effect items it links to. */
export async function planFor(item, rank = item.rank ?? 0) {
  const html = item._source?.system?.description?.value ?? item.system.description.value ?? '';
  const uuids = [...html.matchAll(/@UUID\[(Compendium\.[\w-]+\.[\w-]*effects\.Item\.[^\].]+)\]/g)].map((m) => m[1]);
  const effects = new Map();
  await Promise.all([...new Set(uuids)].map(async (uuid) => {
    const doc = await fromUuid(uuid).catch(() => null);
    if (doc?.type === 'effect') effects.set(uuid, doc);
  }));
  const system = item.system;
  const source = {
    name: item._source?.name ?? item.name,
    type: item.type,
    system: { ...system, slug: system.slug, description: { value: html }, traits: { value: [...(system.traits?.value ?? [])] } },
  };
  const resolve = (uuid) => {
    const doc = effects.get(uuid);
    return doc ? { name: doc.name, system: { ...doc._source.system, slug: doc.slug } } : null;
  };
  const plan = buildPlan(source, { resolve, rank, conditionSlug });
  for (const grant of plan.grants) {
    const doc = grant.kind === 'effect' ? effects.get(grant.uuid) : game.pf2e.ConditionManager.conditions.get(grant.slug);
    grant.img = doc?.img ?? null;
    grant.unidentified = isUnidentified(item);
    grant.marks = Boolean(grant.kind === 'effect' && doc?._source.system.rules.some((r) => r.key === 'TokenMark'));
    grant.label = `${(doc?.name ?? grant.slug).replace(/^(?:Spell )?Effect: /, '')}${grant.value ? ` ${grant.value}` : ''}`;
  }
  return plan;
}

/* -------------------------------------------- */
/*  Weapons and what they carry                 */
/* -------------------------------------------- */

/** The riders of a weapon's message: copied ammunition and upgrades first, then its runes. */
async function ridersOf(message, weapon) {
  const stored = moduleFlags(message).riders ?? game.messages.contents.slice(-50).reverse()
    .find((m) => moduleFlags(m).riders && systemFlags(m).origin?.uuid === systemFlags(message).origin?.uuid)?.flags[MODULE_ID].riders ?? [];
  const carried = stored.filter((r) => !r.rune);
  const known = new Set(carried.map((r) => r.system.slug));
  // Starfinder's Merciful upgrade also lends the weapon the rune of that name.
  const runes = runeSlugs(systemFlags(message).context?.options, weapon).filter((slug) => !known.has(compendiumSlug(slug)));
  return [...carried, ...runes.map((rune) => ({ rune }))];
}

const riderItem = (rider) => (rider?.rune ? findRune(rider.rune) : rider ?? null);

/**
 * Everything on a message that may apply something: the item itself and, for a weapon, its riders.
 * Grants of a rider get an id of their own and remember where they came from.
 */
async function sourcesOf(message, event) {
  const item = findItem(message);
  if (!item) return { sources: [], riders: [] };
  const rank = rankOf(message, item);
  const main = { item, rank, plan: await planFor(item, rank), from: null };
  if (item.type !== 'weapon' || !['strike', 'save', 'card'].includes(event)) return { sources: [main], riders: [] };
  const riders = await ridersOf(message, item);
  const sources = [main];
  for (const [from, rider] of riders.entries()) {
    const doc = await riderItem(rider);
    if (!doc) continue;
    const plan = await planFor(doc, 0);
    for (const grant of plan.grants) {
      Object.assign(grant, { id: `r${from}${grant.id}`, from, via: doc.name });
      grant.unidentified ||= isUnidentified(item);
    }
    const rollOptions = [...(systemFlags(message).origin?.rollOptions ?? []), ...(rider.rollOptions ?? doc.getOriginData?.().rollOptions ?? [])];
    sources.push({ item: doc, rank: 0, plan, from, rollOptions });
  }
  return { sources, riders };
}

const CAUSE = `${MODULE_ID}:cause`;

/**
 * Which weapon, rune or ammunition a save without an item is about. Our own buttons say so; a save
 * rolled from the system's notes is matched to the attacker's recent hits by its kind and DC.
 */
async function findCause(message) {
  const { context } = systemFlags(message);
  const mark = context.options?.find((o) => o.startsWith(`${CAUSE}:`))?.split(':').slice(2);
  if (mark) {
    const strike = game.messages.get(mark[0]);
    const { sources } = strike ? await sourcesOf(strike, 'strike') : { sources: [] };
    return sources.filter((s) => String(s.from) === mark[1]);
  }
  const hitSaver = (m) => {
    const { context: roll } = systemFlags(m);
    if (!roll) return Boolean(systemFlags(m).origin.rollOptions);
    return roll.type === 'attack-roll' && /success/i.test(roll.outcome ?? '')
      && (roll.target?.token ? roll.target.token === message.token?.uuid : roll.target?.actor === message.actor?.uuid);
  };
  const recent = game.messages.contents.slice(-100).reverse()
    .filter((m) => isWeapon(m) && m.actor?.uuid === context.origin.actor && hitSaver(m));
  const seen = new Set();
  for (const candidate of recent) {
    if (seen.size > 5) break;
    seen.add(candidate.id);
    const { sources } = await sourcesOf(candidate, 'strike');
    const asks = (s) => s.plan.checks.filter((c) => c.dc && c.dc === context.dc?.value && context.domains?.includes(c.save));
    let found = sources.filter((s) => asks(s).length && s.plan.grants.some((g) => g.trigger === 'save'));
    if (found.length > 1) {
      // "Frost Rune", "Greater Thundering Rune"
      const label = slugify(context.dc?.label);
      const named = found.filter((s) => label && (asks(s).some((c) => slugify(c.label) === label) || label.includes(slugify(s.item.name.replace(/\s*\(.*/, '')))));
      if (named.length) found = named;
    }
    if (found.length) return found;
  }
  return [];
}

const TRIGGER_SETTING = { cast: 'spells', save: 'rolls', attack: 'rolls', use: 'items', strike: 'strikes' };
function isEnabled(event, item) {
  if (!SUPPORTED_ITEMS.has(item.type) || isIgnored(item)) return false;
  return setting(event === 'card' ? 'items' : TRIGGER_SETTING[event]);
}

/* -------------------------------------------- */
/*  Recipients                                  */
/* -------------------------------------------- */

const tokenSubject = (uuid) => {
  const token = uuid ? fromUuidSync(uuid) : null;
  return token?.actor ? { actor: token.actor, token } : null;
};
const uniqueSubjects = (list) => [...new Map(list.filter(Boolean).map((s) => [s.actor.uuid, s])).values()];

/** Who a cast-time grant lands on, and whether anything about that looks wrong. */
function castSubjects(grant, plan, self, targeted) {
  if (grant.recipient === 'self') return { subjects: [self] };
  if (!targeted.length) {
    return grant.recipient === 'target' && (plan.targets.orSelf || plan.targets.type === 'object')
      ? { subjects: [self] }
      : { subjects: [], problem: 'noTarget' };
  }
  // "If the target is someone other than yourself": nothing happens to the caster.
  if (grant.others && targeted.every((s) => s.actor === self.actor)) return { subjects: [], skip: true };
  const enemies = plan.targets.willing ? targeted.filter((s) => s.actor.isEnemyOf?.(self.actor)) : [];
  // "1 ally and 1 enemy": the ally receives the effect, which marks the enemy.
  if (grant.marks && enemies.length && enemies.length < targeted.length) return { subjects: targeted.filter((s) => !enemies.includes(s)) };
  if (grant.recipient === 'target' && targeted.length > plan.targets.max) return { subjects: [], problem: 'tooMany' };
  return { subjects: targeted, hostile: enemies };
}

/* -------------------------------------------- */
/*  Processing                                  */
/* -------------------------------------------- */

const keyFor = (grant, subject) => `${grant.id}-${subject?.token?.id ?? subject?.actor?.id ?? 'any'}`;
const describe = (subject) => ({ actor: subject?.actor.uuid ?? null, token: subject?.token?.uuid ?? null, name: subject?.token?.name ?? subject?.actor.name ?? null });

/** The tokens on both sides of a save, an attack or a Strike. */
function sides(message, event, origin) {
  if (!['save', 'attack', 'strike'].includes(event)) return null;
  const other = event === 'save' ? origin?.getActiveTokens?.(true, true).at(0)?.uuid : systemFlags(message).context?.target?.token;
  return [message.token?.uuid, other].filter(Boolean);
}

/** Everything effects.js needs to know about where a grant comes from. */
function buildContext(message, item, { event, outcome = null, rank, total = null, casterUser = null, marks = null, rider = false, rollOptions = null }) {
  const flags = systemFlags(message);
  const live = item instanceof Item ? item : null;
  const owner = () => fromUuidSync(((rider ? null : live?.uuid) ?? systemFlags(message).origin?.uuid ?? '').replace(/\.Item\.[^.]+$/, ''));
  // A rune comes from the compendium: whose it is follows from the message.
  const attacker = () => (flags.origin?.uuid ? owner() : fromUuidSync(flags.context?.origin?.actor ?? ''));
  const origin = live?.actor ?? (event !== 'save' ? message.actor : rider ? attacker() : owner());
  return {
    item: live ?? { name: item.name, uuid: item.uuid, level: item.system.level?.value ?? 1, system: item.system },
    origin,
    originToken: message.actor === origin ? message.token : origin?.getActiveTokens?.(true, true).at(0) ?? null,
    rollOptions: rollOptions ?? flags.origin?.rollOptions ?? live?.getOriginData?.().rollOptions ?? [],
    rank,
    outcome,
    roll: outcome ? { total, degreeOfSuccess: degreeIndex(outcome) } : null,
    author: casterUser ?? (event === 'save' ? game.users.find((u) => u.active && !u.isGM && owns(u, origin)) ?? null : message.author),
    messageId: message.id,
    // Whom an effect may mark: whatever was targeted, or for a roll the two sides of it.
    targeted: marks ?? sides(message, event, origin) ?? moduleFlags(message).targets ?? [],
    unidentified: isUnidentified(item),
    choices: {},
    immune: new Map(),
  };
}

const rankOf = (message, item) => (item.type === 'spell' ? Number(systemFlags(message).origin?.castRank) || item.rank || 1 : 0);

async function run(grant, subject, context, automatic, problem = null) {
  // Without a GM online the author does the work, and can only change what they own.
  if (automatic && !subject.actor.isOwner) return { status: 'offer', reason: 'noGM', ...describe(subject) };
  if (!automatic) return { status: 'offer', reason: problem ?? grant.reason ?? null, ...describe(subject) };
  return { ...await applyGrant(grant, subject, { ...context, automatic }), ...describe(subject) };
}

/** May this be done without anyone pressing a button? */
const mayAutomate = (user) => setting('mode') === 'auto' && (user?.isGM || setting('players'));

/** Results of rolls that were deleted by a reroll, until the replacement arrives. */
const rerolled = new Map();
const rerollKey = (message) => `${systemFlags(message).origin?.uuid}|${message.actor?.uuid}`;

/**
 * Area Fire: whoever critically fails also suffers what the weapon does on a critical hit. That goes for
 * its runes and ammunition too, but the save itself is only ever the weapon's own.
 */
const appliesOnSave = (grant, item, outcome) => (grant.trigger === 'save' && grant.from === undefined && grant.outcomes?.includes(outcome))
  || (grant.trigger === 'strike' && (item.type === 'weapon' || grant.from !== undefined) && outcome === 'criticalFailure' && grant.outcomes?.includes('criticalSuccess'));

/** Let Dice So Nice finish, so that an effect icon does not give the roll away. Never waits for long. */
async function diceSettled(message) {
  if (!message.rolls?.length || !game.dice3d?.waitFor3DAnimationByMessageID) return;
  await Promise.race([
    game.dice3d.waitFor3DAnimationByMessageID(message.id),
    new Promise((resolve) => { setTimeout(resolve, 6000); }),
  ]);
}

async function processMessage(message) {
  const event = classify(message);
  if (!event) return;
  await diceSettled(message);
  const { context: check } = systemFlags(message);
  const previous = check?.isReroll ? rerolled.get(rerollKey(message)) : null;
  if (previous) {
    rerolled.delete(rerollKey(message));
    await undoAll(previous);
  }

  const outcome = check?.outcome ?? null;
  const results = {};
  const grants = [];
  if (!systemFlags(message).origin?.uuid) {
    // Two runes can ask for the same save at the same DC; then only the table can tell which this was.
    const found = (await findCause(message)).filter((s) => isEnabled('strike', s.item));
    const riders = found.map((s) => ({ ...plainCopy(s.item), rollOptions: s.rollOptions ?? [] }));
    for (const [from, source] of found.entries()) {
      const relevant = source.plan.grants.filter((g) => g.trigger === 'save' && g.outcomes?.includes(outcome));
      for (const grant of relevant) {
        Object.assign(grant, { id: `r${from}${grant.id.replace(/^r\d+/, '')}`, from, via: source.item.name });
        if (found.length > 1) Object.assign(grant, { certain: false, reason: 'source' });
      }
      Object.assign(results, await resolveSource(message, event, { ...source, from, rider: true }, relevant, outcome));
      grants.push(...relevant);
    }
    if (grants.length) await record(message, grants, results, { riders });
    return;
  }

  const { sources, riders } = await sourcesOf(message, event);
  const saves = [];
  for (const source of sources) {
    const { item, plan } = source;
    if (!isEnabled(source.from === null ? event : 'strike', item)) continue;
    const areaFire = event === 'save' && item.type !== 'spell' && isWeapon(message) && outcome === 'criticalFailure';
    if (event === 'strike' || areaFire) {
      const due = checkAfterHit(plan.checks, areaFire ? 'criticalSuccess' : outcome);
      // The weapon's own save is the one just rolled; an activation's save has to wait for the activation.
      if (due && !(areaFire && source.from === null) && plan.grants.some((g) => g.trigger === 'save' && !g.activated)) saves.push(...pendingSave(message, source, due, areaFire));
    }
    const relevant = plan.grants.filter((g) => {
      if (event === 'cast') return g.trigger === 'cast' || g.trigger === 'card';
      if (event === 'use') return g.trigger === 'use' || g.trigger === 'card';
      if (event === 'card') return g.trigger === 'card' && source.from === null;
      if (event === 'save') return appliesOnSave(g, item, outcome);
      return g.trigger === event && g.outcomes?.includes(outcome);
    });
    if (!relevant.length) continue;
    // A spell can call for other checks too (a flat check, a second save). Weapons are exempt: the
    // system's Area Fire always rolls Reflex, whatever the grenade says.
    if (event === 'save' && !isWeapon(message) && plan.save && check.domains?.length && !check.domains.includes(plan.save)) continue;
    Object.assign(results, await resolveSource(message, event, { ...source, rider: source.from !== null }, relevant, outcome));
    grants.push(...relevant);
  }
  if (Object.keys(results).length || saves.length) await record(message, grants, results, { riders, saves });
}

const plainCopy = (item) => (item instanceof Item ? snapshot(item) : item);

/** A save the creature that was hit still has to make, as stored on the Strike's message. */
function pendingSave(message, { item, from }, check, areaFire) {
  const subject = areaFire ? { actor: message.actor, token: message.token } : tokenSubject(systemFlags(message).context.target?.token);
  if (!subject?.actor) return [];
  const known = CONFIG.PF2E.actionTraits ?? {};
  return [{
    ...describe(subject), from, save: check.save, dc: check.dc, via: item.name, img: item.img ?? null,
    unidentified: isUnidentified(item) || isUnidentified(findItem(message) ?? {}),
    options: [...check.options, ...[...check.traits, ...(item.system.traits?.value ?? [])].filter((t) => t in known).map((t) => `item:trait:${t}`)],
  }];
}

/** Work out who receives the grants of one source, and apply or offer them. */
async function resolveSource(message, event, { item, plan, rank, rider, rollOptions }, relevant, outcome) {
  const { context: check } = systemFlags(message);
  const self = message.actor ? { actor: message.actor, token: message.token ?? null } : null;
  const context = buildContext(message, item, { event, outcome, rank, total: message.rolls?.[0]?.total ?? null, rider, rollOptions });
  const automatic = mayAutomate(message.author) && owns(message.author, message.actor);
  const targeted = uniqueSubjects((moduleFlags(message).targets ?? []).map(tokenSubject));
  const results = {};

  for (const grant of relevant) {
    let subjects = [];
    let problem = null;
    let hostile = [];
    let skip = false;
    if (event === 'save') {
      const caster = context.origin ? { actor: context.origin, token: context.originToken } : null;
      subjects = [grant.recipient === 'self' ? caster : self];
    } else if (event === 'attack' || event === 'strike') {
      subjects = [grant.recipient === 'self' ? self : tokenSubject(check.target?.token)];
    } else if (event === 'use') {
      // Feeding a potion to a friend: exactly one targeted ally takes it, otherwise the user does.
      const ally = targeted.length === 1 && self && targeted[0].actor !== self.actor && targeted[0].actor.isAllyOf?.(self.actor);
      subjects = [ally ? targeted[0] : self];
    } else if (self) {
      ({ subjects, problem = null, hostile = [], skip = false } = castSubjects(grant, plan, self, targeted));
    }
    if (skip) continue;
    subjects = uniqueSubjects(subjects);
    const sure = automatic && grant.certain && !problem;
    if (!subjects.length || (!grant.certain && grant.trigger !== 'save' && event !== 'attack' && event !== 'strike')) {
      results[keyFor(grant, null)] = await run(grant, null, context, false, problem);
      continue;
    }
    for (const subject of subjects) {
      const enemy = hostile.includes(subject);
      results[keyFor(grant, subject)] = await run(grant, subject, context, sure && !enemy, enemy ? 'enemy' : null);
    }
  }
  return results;
}

const slimGrant = ({ id, kind, uuid, slug, value, duration, recipient, label, img, unidentified, from, via }) => ({
  id, kind, uuid, slug, value, duration, recipient, label, img, unidentified, ...(from === undefined ? {} : { from, via }),
});

/** @param {{riders?: object[], saves?: object[]}} [extra] */
async function record(message, grants, results, { riders = [], saves = [] } = {}) {
  if (!game.messages.has(message.id)) {
    // Rerolled while we were working: keep what we did so that the new roll can take it back.
    rerolled.set(rerollKey(message), results);
    return;
  }
  const plan = Object.fromEntries(grants.map((g) => [g.id, slimGrant(g)]));
  await message.update({ flags: { [MODULE_ID]: { plan, results, ...(riders.length ? { riders } : {}), ...(saves.length ? { saves } : {}) } } });
}

async function undoAll(results) {
  for (const result of Object.values(results)) {
    if (result.status !== 'applied') continue;
    const actor = result.actor ? fromUuidSync(result.actor) : null;
    if (actor?.isOwner) await undoGrant(actor, result);
  }
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

export function onCreateMessage(message, _options, userId) {
  if (message.author?.id !== userId || !isResponsible(message) || !classify(message)) return;
  enqueue(message, () => processMessage(message)).catch(() => {});
}

export function onDeleteMessage(message) {
  const { results } = moduleFlags(message);
  if (!results || !message.rolls?.length || !isResponsible(message)) return;
  const key = rerollKey(message);
  rerolled.set(key, results);
  setTimeout(() => { if (rerolled.get(key) === results) rerolled.delete(key); }, 60_000);
}

/* -------------------------------------------- */
/*  Buttons                                     */
/* -------------------------------------------- */

/** Who a button without a fixed creature acts on: current targets, then the placed area, then selection. */
function pickSubjects(message, grant, useTargets) {
  const self = message.actor ? { actor: message.actor, token: message.token ?? null } : null;
  if (grant.recipient === 'self' && !useTargets) return self ? [self] : [];
  const targets = Array.from(game.user.targets, (t) => t.document);
  // region.tokens is kept up to date by the GM's client, so it lags behind, or stays empty without a GM.
  const inArea = () => {
    const areas = (canvas.scene?.regions.contents ?? []).filter((r) => r.message === message);
    return canvas.scene?.tokens.filter((t) => areas.some((area) => t.testInsideRegion(area))) ?? [];
  };
  const selected = () => canvas.tokens?.controlled.map((t) => t.document) ?? [];
  const tokens = [targets, inArea(), selected()].find((list) => list.length) ?? [];
  return uniqueSubjects(tokens.map((token) => (token.actor ? { actor: token.actor, token } : null)));
}

/** Handle a click on a card. Works locally where it can and asks the GM where it cannot. */
export async function onCardAction(message, { action, key, useTargets }) {
  const { plan, results } = moduleFlags(message);
  const grant = plan?.[key.split('-')[0]];
  const result = results?.[key];
  if (!grant || !result) return;
  let subjects = result.actor ? [{ actor: result.actor, token: result.token }] : [];
  if (action === 'apply' && !subjects.length) {
    subjects = pickSubjects(message, grant, useTargets).map((s) => ({ actor: s.actor.uuid, token: s.token?.uuid ?? null }));
    if (!subjects.length) {
      ui.notifications.warn(localize('Warn.PickTarget'));
      return;
    }
  }
  const request = { messageId: message.id, action, key, subjects, marks: Array.from(game.user.targets, (t) => t.document.uuid) };
  const ownsAll = subjects.every((s) => fromUuidSync(s.actor)?.isOwner);
  if (game.user.isGM || (!game.users.activeGM && ownsAll && message.canUserModify(game.user, 'update'))) {
    await onApplyQuery(request, { user: game.user });
    return;
  }
  if (!game.users.activeGM) {
    ui.notifications.warn(localize('Warn.NoGM'));
    return;
  }
  const allowed = await game.users.activeGM.query(APPLY_QUERY, request, { timeout: 120_000 });
  if (allowed === false) ui.notifications.warn(localize('Warn.NotAllowed'));
}

/** Roll a save that a hit called for, as the system's own inline checks do. */
export async function onSaveAction(message, index, event) {
  const pending = moduleFlags(message).saves?.[index];
  const actor = pending && (tokenSubject(pending.token)?.actor ?? fromUuidSync(pending.actor ?? ''));
  if (!actor?.isOwner) return;
  const { showCheckDialogs } = game.user.settings;
  const attacker = systemFlags(message).context?.type === 'saving-throw' ? findItem(message)?.actor : message.actor;
  await actor.getStatistic(pending.save)?.roll({
    origin: attacker ?? null,
    dc: pending.dc ? { value: pending.dc, label: pending.unidentified ? null : pending.via } : attacker?.classDC?.dc ?? null,
    extraRollOptions: [...pending.options, `${CAUSE}:${message.id}:${pending.from}`],
    skipDialog: event.shiftKey ? showCheckDialogs : !showCheckDialogs,
  });
}

/** Carry out a button press. The request only names things already on the card. */
export async function onApplyQuery({ messageId, action, key, subjects, marks }, { user }) {
  const message = game.messages.get(messageId);
  const { plan, results } = message ? moduleFlags(message) : {};
  const grant = plan?.[String(key).split('-')[0]];
  const stored = results?.[key];
  if (!grant || !stored || !Array.isArray(subjects)) return false;
  // Where the card already names a creature, the card decides, whatever the request says.
  const wanted = stored.actor ? [{ actor: stored.actor, token: stored.token }] : subjects;
  const resolved = uniqueSubjects(wanted.map(({ actor, token }) => tokenSubject(token) ?? (fromUuidSync(actor) ? { actor: fromUuidSync(actor), token: null } : null)));

  if (!user.isGM) {
    const caster = owns(user, message.actor) || owns(user, message.item?.actor);
    if (!setting('players') || !resolved.length) return false;
    if (action === 'undo' ? !resolved.every((s) => owns(user, s.actor)) : !caster && !resolved.every((s) => owns(user, s.actor))) return false;
  }

  return enqueue(message, async () => {
    const current = moduleFlags(message).results?.[key];
    if (!current) return false;
    if (action === 'undo') {
      if (current.status !== 'applied') return true;
      const actor = fromUuidSync(current.actor);
      if (actor) await undoGrant(actor, current);
      await message.update({ flags: { [MODULE_ID]: { results: { [key]: { status: 'undone', items: null, restore: null, condition: null } } } } });
      return true;
    }
    if (current.status === 'applied') return true;
    const rider = grant.from === undefined ? null : moduleFlags(message).riders?.[grant.from];
    const item = rider ? await riderItem(rider) : findItem(message);
    if (!item) return false;
    const rollOptions = rider ? [...(systemFlags(message).origin?.rollOptions ?? []), ...(rider.rollOptions ?? item.getOriginData?.().rollOptions ?? [])] : null;
    const event = classify(message);
    const outcome = systemFlags(message).context?.outcome ?? current.outcome ?? null;
    const context = buildContext(message, item, { event, outcome, rank: rankOf(message, item), casterUser: user, total: message.rolls?.[0]?.total ?? null, marks: Array.isArray(marks) && marks.length ? marks : null, rider: Boolean(rider), rollOptions });
    const update = {};
    for (const subject of resolved) {
      const target = current.actor ? key : keyFor(grant, subject);
      if (moduleFlags(message).results?.[target]?.status === 'applied') continue;
      update[target] = { ...await applyGrant(grant, subject, context), ...describe(subject) };
    }
    await message.update({ flags: { [MODULE_ID]: { results: update } } });
    return true;
  });
}

/* -------------------------------------------- */
/*  PF2e Toolbelt: saves rolled on the card     */
/* -------------------------------------------- */

/**
 * Toolbelt's Target Helper rolls saves without posting them, so there is no message to react to. Its
 * hooks run for whoever rolled; the outcome is passed on to the GM and shown on the spell's card.
 */
export async function onToolbeltSave({ message, target, rollMessage, rollMessageData, data }) {
  const outcome = rollMessage ? systemFlags(rollMessage).context?.outcome : rollMessageData?.context?.outcome ?? data?.success;
  if (!message || !target?.uuid || !outcome) return;
  const request = { messageId: message.id, token: target.uuid, outcome, total: data?.value ?? null, hidden: Boolean(data?.private) };
  if (game.user.isGM || !game.users.activeGM) await onSaveQuery(request, { user: game.user });
  else await game.users.activeGM.query(SAVE_QUERY, request, { timeout: 120_000 });
}

export async function onSaveQuery({ messageId, token, outcome, total, hidden }, { user }) {
  const message = game.messages.get(messageId);
  const subject = tokenSubject(token);
  if (!message || !subject || !owns(user, subject.actor) || !(degreeIndex(outcome) >= 0) || degreeIndex(outcome) === null) return false;
  return enqueue(message, async () => {
    const { sources, riders } = await sourcesOf(message, 'save');
    const enabled = sources.filter((s) => isEnabled(s.from === null ? 'save' : 'strike', s.item));
    if (!enabled.length) return false;
    const saves = enabled.flatMap((s) => s.plan.grants).filter((g) => g.trigger === 'save' || g.trigger === 'strike');

    // A second roll by the same creature replaces the first.
    const stored = moduleFlags(message).results ?? {};
    const earlier = Object.fromEntries(saves.map((g) => keyFor(g, subject)).filter((k) => stored[k]).map((k) => [k, stored[k]]));
    await undoAll(earlier);
    const results = Object.fromEntries(Object.keys(earlier).map((k) => [k, { status: 'superseded', items: null, restore: null, condition: null }]));

    const automatic = mayAutomate(user);
    const applied = [];
    for (const { item, rank, plan, from, rollOptions } of enabled) {
      const context = buildContext(message, item, { event: 'save', outcome, rank, total, rider: from !== null, rollOptions });
      const caster = context.origin ? { actor: context.origin, token: context.originToken } : null;
      for (const grant of plan.grants.filter((g) => appliesOnSave(g, item, outcome))) {
        const recipient = grant.recipient === 'self' ? caster : subject;
        if (!recipient) continue;
        results[keyFor(grant, subject)] = { outcome, hidden, ...await run(grant, recipient, context, automatic && grant.certain) };
        applied.push(grant);
      }
    }
    if (Object.keys(results).length && message.canUserModify(game.user, 'update')) await record(message, applied, results, { riders });
    return true;
  });
}
