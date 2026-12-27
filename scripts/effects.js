/**
 * Puts grants on actors and takes them off again. Everything here runs on a client that is allowed
 * to change the actor: the active GM, or a player acting on a character they own.
 */
import { MODULE_ID, OUTCOMES } from './constants.js';
import { choiceOutcome } from './plan.js';
import { askCaster } from './choices.js';

const clone = (data) => foundry.utils.deepClone(data);
export const localize = (key, data) => (data ? game.i18n.format(`S187AUTO.${key}`, data) : game.i18n.localize(`S187AUTO.${key}`));

/* -------------------------------------------- */
/*  Building the item data                      */
/* -------------------------------------------- */

/** The same context the system records when an effect link is dragged from chat onto a sheet. */
function buildContext({ item, origin, originToken, rollOptions, roll }, actor, token) {
  const casting = item?.isOfType?.('spell') ? item.spellcasting : null;
  return {
    origin: {
      actor: origin?.uuid ?? actor.uuid,
      token: originToken?.uuid ?? null,
      item: item?.uuid ?? null,
      spellcasting: casting ? {
        attribute: { type: item.attribute, mod: casting.statistic?.attributeModifier?.value ?? 0 },
        tradition: casting.tradition,
      } : null,
      rollOptions: rollOptions ?? item?.getOriginData?.().rollOptions ?? [],
    },
    target: { actor: actor.uuid, token: token?.uuid ?? null },
    roll: roll ?? null,
  };
}

async function toDurationData(duration, actor) {
  if (!duration) return { unit: 'unlimited', value: -1, expiry: null, sustained: false };
  let { value } = duration;
  if (duration.formula) {
    const roll = await new Roll(duration.formula).evaluate();
    await roll.toMessage({
      speaker: ChatMessage.getSpeaker({ actor }),
      flavor: localize('Chat.DurationRoll', { unit: localize(`Units.${duration.unit}`) }),
    }, { messageMode: 'gm' });
    value = roll.total;
  }
  return { unit: duration.unit, value, expiry: duration.expiry, sustained: false };
}

/**
 * "Until the end of its next turn" is counted on the target's turn, while the system always counts
 * from the origin's. Re-anchor the effect to the target's place in the initiative order.
 */
async function anchorToTarget(effect, duration, actor) {
  if (duration?.anchor !== 'target' || !game.combat?.started) return;
  const initiative = actor.combatant?.initiative;
  const current = game.combat.combatant?.initiative;
  if (typeof initiative !== 'number' || typeof current !== 'number') return;
  const stillToCome = initiative < current;
  // "This turn" is over when the turn in progress is.
  const thisTurn = duration.now && initiative === current;
  await effect.update({
    'system.start.initiative': duration.edge === 'start' ? initiative + 0.001 : initiative,
    'system.duration.value': stillToCome || thisTurn ? 0 : 1,
    'system.duration.expiry': 'turn-end',
  });
}

function spellTraits(item) {
  const known = CONFIG.PF2E.effectTraits ?? {};
  return (item?.system?.traits?.value ?? []).filter((t) => t in known);
}

/**
 * The spell's traits, minus any the creature has just become immune to through an earlier part of the
 * same result: the system refuses to create effects that carry those.
 */
function lastingTraits(actor, item) {
  return spellTraits(item).filter((trait) => !actor.isImmuneTo({ name: item.name, type: 'effect', system: { traits: { value: [trait] } } }));
}

/* -------------------------------------------- */
/*  Choices                                     */
/* -------------------------------------------- */

/** Answer the choices we can: the rolled degree of success, and what an earlier target already picked. */
async function fillChoices(data, context, shared) {
  for (const [index, rule] of data.system.rules.entries()) {
    if (rule.key !== 'ChoiceSet' || 'selection' in rule) continue;
    if (index in shared) {
      rule.selection = clone(shared[index]);
      continue;
    }
    if (!Array.isArray(rule.choices)) continue;
    const rolled = context.outcome && rule.choices.find((c) => choiceOutcome(c) === context.outcome);
    if (rolled) {
      rule.selection = clone(rolled.value);
      continue;
    }
    const answer = await askCaster(context, rule, data);
    if (answer !== undefined) {
      rule.selection = answer;
      shared[index] = clone(answer);
    }
  }
}

/** Remember what was picked on the first target, unless the choice was about that target's own gear. */
function rememberChoices(created, shared) {
  for (const [index, rule] of (created._source.system.rules ?? []).entries()) {
    if (rule.key !== 'ChoiceSet' || rule.selection === undefined || rule.selection === null) continue;
    const personal = !Array.isArray(rule.choices) && (rule.choices?.ownedItems || rule.choices?.attacks || rule.choices?.unarmedAttacks);
    if (!personal && !(Array.isArray(rule.choices) && rule.choices.every(choiceOutcome))) shared[index] ??= clone(rule.selection);
  }
}

/* -------------------------------------------- */
/*  Applying                                    */
/* -------------------------------------------- */

/**
 * Effects such as Vindicator's Mark work against one marked creature. Left alone, the system marks
 * whatever the GM has targeted, or asks the GM; the creature the caster targeted is the right one.
 */
function fillMark(data, context, token) {
  const others = (context.targeted ?? []).filter((uuid) => uuid !== token?.uuid);
  if (others.length !== 1) return;
  for (const rule of data.system.rules) if (rule.key === 'TokenMark' && !rule.uuid) [rule.uuid] = others;
}

/** An effect and everything it brought along, some of which would outlive it. */
function withGranted(actor, id) {
  const ids = [id];
  for (const parent of ids) {
    for (const item of actor.items) {
      if (item.flags[game.system.id]?.grantedBy?.id === parent && !ids.includes(item.id)) ids.push(item.id);
    }
  }
  return ids;
}

const picksOwnGear = (effect) => effect.system.rules.some((r) => r.key === 'ChoiceSet' && !Array.isArray(r.choices) && r.choices?.ownedItems);

async function applyEffect(grant, actor, token, context) {
  const source = await fromUuid(grant.uuid);
  if (source?.type !== 'effect') return { status: 'missing' };
  const rank = context.rank || context.item?.level || source.system.level.value;

  // The rules never stack two castings of the same thing: the stronger one stands, an equal or weaker
  // one is refreshed. Effects tied to one of the target's weapons may exist once per weapon.
  const replaced = [];
  if (!picksOwnGear(source)) {
    const same = actor.itemTypes.effect.filter((e) => e.sourceId === source.uuid && !e.isExpired && !e.fromAura);
    if (same.some((e) => e.level > rank)) return { status: 'stronger' };
    replaced.push(...same);
  }

  const data = source.toObject();
  delete data._id;
  data._stats = { ...data._stats, compendiumSource: source.uuid };
  data.system.level.value = rank;
  data.system.context = buildContext(context, actor, token);
  const ownTraits = data.system.traits.value.length > 0;
  if (!ownTraits) data.system.traits.value = lastingTraits(actor, context.item);
  if (grant.duration) data.system.duration = await toDurationData(grant.duration, actor);
  if (context.unidentified) data.system.unidentified = true;
  data.flags[MODULE_ID] = { message: context.messageId, item: context.item?.uuid ?? null };
  fillMark(data, context, token);
  // Better a button than a prompt that holds up everything the caster does next.
  if (context.automatic && data.system.rules.some((r) => r.key === 'TokenMark' && !r.uuid)) return { status: 'offer', reason: 'noMark' };
  await fillChoices(data, context, (context.choices[grant.uuid] ??= {}));

  if (ownTraits && actor.isImmuneTo(data)) return { status: 'immune' };
  const [created] = await actor.createEmbeddedDocuments('Item', [data]);
  if (!created) return { status: 'cancelled' };
  rememberChoices(created, context.choices[grant.uuid]);
  const restore = replaced.filter((e) => actor.items.has(e.id)).map((e) => e.toObject());
  if (restore.length) await actor.deleteEmbeddedDocuments('Item', restore.flatMap((e) => withGranted(actor, e._id)));
  return { status: 'applied', items: withGranted(actor, created.id), restore };
}

async function applyCondition(grant, actor, token, context) {
  if (actor.isImmuneTo(grant.slug)) return { status: 'immune' };
  const base = game.pf2e.ConditionManager.conditions.get(grant.slug);
  if (!base) return { status: 'missing' };

  if (!grant.duration || grant.duration.unit === 'unlimited') {
    const current = actor.itemTypes.condition.find((c) => c.slug === grant.slug && !c.isLocked);
    if (current && (!grant.value || current.value >= grant.value)) return { status: 'kept' };
    if (current) {
      const previous = current._source.system.value.value;
      await game.pf2e.ConditionManager.updateConditionValue(current.id, actor, grant.value);
      return { status: 'applied', condition: { id: current.id, value: grant.value, previous } };
    }
    const data = base.toObject();
    delete data._id;
    if (data.system.value.isValued) data.system.value.value = grant.value ?? 1;
    const [created] = await actor.createEmbeddedDocuments('Item', [data]);
    return created ? { status: 'applied', items: [created.id] } : { status: 'cancelled' };
  }

  // A condition with a time limit is wrapped in an effect, which is how the system expires things.
  const key = `${context.item?.uuid ?? ''}#${grant.slug}`;
  // One result can give the same condition twice: "slowed 3 until its next turn, and slowed 1 for 1 minute".
  const same = actor.itemTypes.effect.filter((e) => e.getFlag(MODULE_ID, 'key') === key && !e.isExpired
    && e.getFlag(MODULE_ID, 'message') !== context.messageId);
  if (same.some((e) => (e.getFlag(MODULE_ID, 'value') ?? 0) > (grant.value ?? 0))) return { status: 'stronger' };
  const label = `${base.name}${grant.value ? ` ${grant.value}` : ''}`;
  const rule = { key: 'GrantItem', uuid: base.uuid, inMemoryOnly: true };
  if (grant.value) rule.alterations = [{ mode: 'override', property: 'badge-value', value: grant.value }];
  const sourceName = context.item?.name ?? localize('Chat.Unknown');
  const data = {
    name: `${sourceName} (${label})`,
    type: 'effect',
    img: base.img,
    flags: { [MODULE_ID]: { message: context.messageId, item: context.item?.uuid ?? null, key, value: grant.value ?? null } },
    system: {
      description: { value: `<p>${localize('Chat.GrantedBy', { source: foundry.utils.escapeHTML(sourceName) })}</p>` },
      level: { value: Math.max(1, context.rank || context.item?.level || 1) },
      duration: await toDurationData(grant.duration, actor),
      traits: { value: lastingTraits(actor, context.item) },
      rules: [rule],
      context: buildContext(context, actor, token),
      unidentified: Boolean(context.unidentified),
      tokenIcon: { show: false },
    },
  };
  const [created] = await actor.createEmbeddedDocuments('Item', [data]);
  if (!created) return { status: 'cancelled' };
  await anchorToTarget(created, grant.duration, actor);
  const restore = same.map((e) => e.toObject());
  if (restore.length) await actor.deleteEmbeddedDocuments('Item', restore.map((e) => e._id));
  return { status: 'applied', items: [created.id], restore };
}

/** Immunity to mental, fear, sleep, ... or to magic itself comes from the spell, not from what it inflicts. */
function isImmuneToSource(actor, item) {
  if (item?.isOfType?.('spell') && actor.isImmuneTo(item)) return true;
  const traits = spellTraits(item);
  return traits.length > 0 && actor.isImmuneTo({ name: item.name, type: 'effect', system: { traits: { value: traits } } });
}

/** Apply one grant to one actor and describe what happened, in a form undoGrant can reverse. */
export async function applyGrant(grant, { actor, token }, context) {
  if (!actor || !['character', 'npc', 'familiar'].includes(actor.type)) return { status: 'invalid' };
  // Judged once for everything one result does: "blinded for 1 round and sickened 1" makes the creature
  // immune to visual effects halfway through.
  if (!context.immune.has(actor.uuid)) context.immune.set(actor.uuid, isImmuneToSource(actor, context.item));
  if (context.immune.get(actor.uuid)) return { status: 'immune' };
  return grant.kind === 'effect'
    ? applyEffect(grant, actor, token, context)
    : applyCondition(grant, actor, token, context);
}

/** Reverse a result. Anything the table has since changed or removed by hand is left alone. */
export async function undoGrant(actor, result) {
  const ids = (result.items ?? []).filter((id) => actor.items.has(id));
  if (ids.length) await actor.deleteEmbeddedDocuments('Item', ids);
  if (result.condition) {
    const { id, value, previous } = result.condition;
    if (actor.items.get(id)?._source.system.value.value === value) {
      await game.pf2e.ConditionManager.updateConditionValue(id, actor, previous);
    }
  }
  const restore = (result.restore ?? []).filter((data) => !actor.items.has(data._id));
  if (restore.length) await actor.createEmbeddedDocuments('Item', restore, { keepId: true });
}

export const degreeIndex = (outcome) => {
  const index = OUTCOMES.indexOf(outcome);
  return index < 0 ? null : index;
};
