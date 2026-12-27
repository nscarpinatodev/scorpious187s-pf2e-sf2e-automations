export const MODULE_ID = 'scorpious187s-pf2e-sf2e-automations';
export const LIB_ID = 'scorpious187s-lib';
export const SUPPORTED_SYSTEMS = ['pf2e', 'sf2e'];

/** Degrees of success, worst first. The index matches the system's own numbering. */
export const OUTCOMES = ['criticalFailure', 'failure', 'success', 'criticalSuccess'];

/** Roll option the system adds to the chat card of a real cast, and not to a card that was only posted. */
export const CAST_OPTION = 'origin:action:slug:cast-a-spell';

/** Conditions that carry a number. */
export const VALUED_CONDITIONS = new Set([
  'clumsy', 'doomed', 'drained', 'enfeebled', 'frightened', 'glitching',
  'sickened', 'slowed', 'stunned', 'stupefied',
]);

/** Conditions without a number that a spell or item can hand out. */
export const FLAT_CONDITIONS = new Set([
  'blinded', 'confused', 'controlled', 'dazzled', 'deafened', 'fascinated', 'fatigued', 'fleeing',
  'grabbed', 'immobilized', 'invisible', 'off-guard', 'paralyzed', 'petrified', 'prone', 'quickened',
  'restrained', 'suppressed', 'unconscious', 'untethered',
]);

/**
 * Conditions with their own way of ending (they count down, or an action removes them), so a duration
 * later in the same sentence does not belong to them: "Frightened 3 and Fleeing for 1 round".
 */
export const SELF_ENDING_CONDITIONS = new Set([
  'doomed', 'drained', 'frightened', 'glitching', 'prone', 'sickened',
]);
