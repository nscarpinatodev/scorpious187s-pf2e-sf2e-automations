/**
 * Corrections for spells and items whose text the parser cannot read on its own, keyed by slug. The slug
 * of a name without its brackets covers every grade of an item.
 *
 *   recipient: 'self' | 'target'   who the effect items land on
 *   trigger:   'cast' | ...        when they are applied
 *   outcomes:  [...]               degrees of success for that trigger
 *   certain:   boolean             apply them automatically, or only offer a button
 *   ask:       true | [...]        offer everything, or only these conditions, as buttons
 *   durations: {slug: duration, 'failure:slug': duration}
 *                                  how long a condition lasts, where the text gives no duration; with a
 *                                  degree of success, in place of whatever was read
 *                                  {slug: null}: it has no set end, whatever was read
 *   others:    true                never applies to the caster
 *   add:       [{slug, value?, duration?, trigger?, recipient?, outcomes?}]  conditions to hand out in addition
 *   dropConditions: true           ignore conditions read from the text
 */
const rounds = (value) => ({ unit: 'rounds', value, expiry: 'turn-start' });
const minutes = (value) => ({ unit: 'minutes', value, expiry: 'turn-start' });
const turn = (anchor, edge) => ({ unit: 'rounds', value: 1, expiry: `turn-${edge}`, anchor, edge });
const FAILED = ['failure', 'criticalFailure'];
const onCritical = (condition) => ({ ...condition, trigger: 'strike', recipient: 'target', outcomes: ['criticalSuccess'] });
const all = (slugs, entry) => Object.fromEntries(slugs.map((slug) => [slug, entry]));

export const OVERRIDES = {
  // The caster gains the benefit when the target fails its save.
  'death-knell': { recipient: 'self', trigger: 'save', outcomes: FAILED, certain: true },
  'savor-the-sting': { recipient: 'self', trigger: 'save', outcomes: FAILED, certain: true },

  // The system has no effect item for these; the condition is the whole spell.
  invisibility: { add: [{ slug: 'invisible', duration: minutes(10) }] },

  // "You gain ... against the target": the effect is the caster's.
  ...all([
    'analyze-target', 'bind-heroic-spirit', 'celestial-brand', 'manifest-will', 'organsight', 'read-aura', 'spirit-sense',
    'subjective-reality', 'vision-of-weakness',
  ], { recipient: 'self' }),
  // These have no "Targets" entry, but the text names one.
  ...all(['eldritch-bond', 'wild-bond'], { recipient: 'target' }),

  // The effect starts later, needs a further check, or belongs to someone the card cannot know.
  ...all([
    'albatross-curse', 'arcane-countermeasure', 'build-healing-station', 'carcinization', 'divine-dragons-watch', 'extract-poison', 'fishing-spot', 'forge',
    'garden-of-healing', 'gray-shadow', 'hand-of-the-apprentice', 'helpful-reload', 'ki-cutting-sight', 'knock',
    'life-connection', 'lifelink-surge', 'murmuration', 'muscle-barrier', 'nymphs-token', 'primal-summons', 'song-of-the-soul',
    'thermal-remedy', 'true-target',
    'demortification-oil', 'discord-fulu', 'golden-breath-fulu', 'oil-of-corpse-restoration', 'skinstitch-salve',
    'spun-cloud-blue', 'therapeutic-snap-peas', 'touch-of-the-void', 'valorous-coin',
  ], { certain: false }),

  // Results of another check, one of several versions, or durations no sentence states outright.
  ...all([
    'brimstone-rain', 'cosmic-form', 'curse-of-lost-time', 'divinity-leech', 'heaving-earth', 'heinous-future', 'impending-doom',
    'incarnate-ancestry', 'kraken-bottle', 'lifes-fresh-bloom', 'medusas-wrath', 'shadow-prison', 'tear-the-veil', 'undertaker', 'vibrant-vibrato', 'wilding-word',
    'alicorn-trigger', 'giant-killing', 'giant-killing-greater', 'heart-of-sarnax', 'lamentation-of-the-faithless',
    'mantle-of-the-grogrisant', 'radiant-spark', 'reducer-round', 'rose-of-loves-lost', 'sanctified-beans', 'security-badge',
    'seventh-prism-pentagonal', 'seventh-prism-triangular', 'the-desert', 'vitalizing', 'vitalizing-greater',
    'graviton-crystal-tactical', 'horrid-figurine', 'blackaxe', 'clockwork-sun', 'mindrender-baton', 'signal-skyrocket', 'zarothrasks-contract',
  ], { ask: true }),
  'eject-soul': { ask: ['invisible'] },
  'phantasmal-killer': { ask: ['fleeing'] },
  'leaden-weight': { ask: ['prone'] },
  'stalker-bane-snare': { ask: ['invisible'] },

  'glue-bomb': { ask: ['immobilized'] },
  // The penalty is for an ordinary hit; a critical one sickens instead.
  'sulfur-bomb': {
    trigger: 'strike', outcomes: ['success'],
    add: [{ slug: 'sickened', value: 1, trigger: 'strike', recipient: 'target', outcomes: ['criticalSuccess'] }],
  },
  // Runes and ammunition: what the wielder's critical hits do, where the text spreads it over two sentences
  // or parks it in an effect item.
  crushing: { trigger: 'strike', outcomes: ['criticalSuccess'], recipient: 'target', certain: true },
  // It asks for the energy type each time, which would hold up everything else until someone answers.
  'energy-vulnerability': { trigger: 'strike', outcomes: ['criticalSuccess'], recipient: 'target', certain: false },
  rooting: { add: [onCritical({ slug: 'immobilized', duration: rounds(1) }), onCritical({ slug: 'clumsy', value: 1, duration: rounds(1) })] },
  nightmare: { add: [onCritical({ slug: 'stupefied', value: 1 })] },
  'ashen-greater': {
    add: [
      { slug: 'confused', duration: rounds(1), trigger: 'save', recipient: 'target', outcomes: ['failure'] },
      { slug: 'confused', duration: minutes(1), trigger: 'save', recipient: 'target', outcomes: ['criticalFailure'] },
    ],
  },
  'blister-ammunition': { add: [onCritical({ slug: 'dazzled', duration: rounds(1) })] },
  'flesh-eater-ammunition': { add: [onCritical({ slug: 'clumsy', value: 1 })] },
  'daybreak-ammunition': { trigger: 'strike', outcomes: ['success', 'criticalSuccess'], recipient: 'target', certain: true },
  'escalation-ammunition': { trigger: 'save', outcomes: FAILED, recipient: 'target', certain: true },
  // Only for a target that can Cast Spells; only the hit says how long.
  'runeveil-ammunition': { certain: false },
  'rattling-bolt': { ask: true },
  // An effect or invisibility is suppressed, not the target.
  ...all(['coalescing-ammunition', 'painter-ammunition'], { dropConditions: true }),
  // Until thawed; the hour is how long thawing takes.
  cryolizer: { durations: { paralyzed: null } },
  'holy-module': { durations: { dazzled: turn('origin', 'end') } },
  // The effect item is for an action the drinker may take later.
  'vengeful-demons-tears': { certain: false, add: [{ slug: 'quickened', duration: rounds(3), trigger: 'use', recipient: 'self' }] },
  // The bonus to AC is for "someone other than yourself".
  'lay-on-hands': { others: true },

  'infectious-ennui': { durations: { 'success:slowed': turn('target', 'end') } },
  'skyglass-prison': { durations: { 'success:immobilized': turn('origin', 'start') } },
  'lightning-lasso': { durations: { 'criticalFailure:restrained': turn('origin', 'end') } },
  'bestial-curse': { durations: { 'failure:clumsy': { unit: 'hours', value: 1, expiry: 'turn-start' } } },
  'chroma-kaleidoscope': { durations: { 'failure:dazzled': rounds(2), 'criticalFailure:dazzled': rounds(2) } },
  'darkened-eyes': { durations: { blinded: minutes(1) } },
  'shared-nightmare': { durations: { confused: minutes(1) } },
  // "Become clumsy 1 round": the book left out the value.
  'magnetic-bola': { durations: { clumsy: rounds(1) } },
  'liars-bangle': { durations: { stupefied: minutes(1) } },
};
