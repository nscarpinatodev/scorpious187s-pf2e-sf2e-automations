/**
 * Turns the rules text of a spell or item into a list of things it applies.
 *
 * Pure text in, plain data out: nothing here touches Foundry, so the same code runs in the game,
 * in the unit tests and in tools/coverage.mjs.
 *
 * Every grant is marked `certain` or not. Certain grants are applied automatically. The rest are
 * sentences with an "if", an "or", a "you" and so on; the chat card offers those as buttons, because
 * only the table knows whether they are true.
 */
import { FLAT_CONDITIONS, SELF_ENDING_CONDITIONS, VALUED_CONDITIONS } from './constants.js';

const EFFECT_PACK = /(?:^|-)effects$/;
const CONDITION_PACK = /^condition(?:item)?s$/;
const LINK = /@UUID\[(Compendium\.([\w-]+)\.([\w-]+)\.Item\.([^\].]+))\](?:\{([^}]*)\})?/g;

const HEADINGS = {
  'critical success': 'criticalSuccess',
  'critical hit': 'criticalSuccess',
  success: 'success',
  hit: 'success',
  failure: 'failure',
  'critical failure': 'criticalFailure',
};

const UNITS = {
  round: 'rounds', minute: 'minutes', hour: 'hours', day: 'days', week: 'days', month: 'days', year: 'days',
};
const UNIT_SCALE = { week: 7, month: 30, year: 365 };
const NUMBER_WORDS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

export const slugify = (text) => String(text ?? '')
  .toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const toNumber = (text) => NUMBER_WORDS[text?.toLowerCase()] ?? Number(text);

/* -------------------------------------------- */
/*  Durations                                   */
/* -------------------------------------------- */

const TIMED = /\b(?:(\d+d\d+)|(\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten))\s+(round|minute|hour|day|week|month|year)s?\b/i;
const TURN = /\buntil (?:the )?(?:(start|beginning|end) of )?(your|its|their|the target's|the creature's)( next)?(?: current)? turn( begins| starts| ends)?/i;
const THIS_TURN = /\b(?:for )?th(?:is|at) turn\b/i;

/**
 * Read the first duration in a piece of text.
 * @returns {{unit: string, value: number, expiry: string|null, formula?: string, anchor?: string, edge?: string}|null}
 *   `formula` is a dice expression still to be rolled; `anchor` says whose turn ends the effect, and
 *   `now` that it can be the turn in progress.
 */
export function parseDuration(text) {
  if (!text) return null;
  const found = [];

  const timed = TIMED.exec(text);
  if (timed) {
    const word = timed[3].toLowerCase();
    const duration = {
      unit: UNITS[word],
      value: timed[1] ? 1 : toNumber(timed[2]) * (UNIT_SCALE[word] ?? 1),
      expiry: 'turn-start',
    };
    if (timed[1]) duration.formula = timed[1].toLowerCase();
    found.push([timed.index, duration]);
  }

  const turn = TURN.exec(text);
  if (turn && (turn[1] || turn[4])) {
    const edge = /end/i.test(turn[1] ?? turn[4]) ? 'end' : 'start';
    const anchor = turn[2].toLowerCase() === 'your' ? 'origin' : 'target';
    const duration = { unit: 'rounds', value: 1, expiry: edge === 'end' ? 'turn-end' : 'turn-start', anchor, edge };
    // "Until the end of its turn", without "next", can mean the turn being taken right now.
    if (edge === 'end' && turn[1] && !turn[3]) Object.assign(duration, { now: true, value: anchor === 'origin' ? 0 : 1 });
    found.push([turn.index, duration]);
  }
  const now = THIS_TURN.exec(text);
  if (now) found.push([now.index, { unit: 'rounds', value: 1, expiry: 'turn-end', anchor: 'target', edge: 'end', now: true }]);

  const daily = /\buntil (?:the next time )?(?:you|the target|they|its|your|their)[^.]{0,30}daily preparations/i.exec(text);
  if (daily) found.push([daily.index, { unit: 'days', value: 1, expiry: 'turn-start' }]);

  const forever = /\b(?:permanent(?:ly)?|unlimited)\b/i.exec(text);
  if (forever) found.push([forever.index, { unit: 'unlimited', value: -1, expiry: null }]);

  found.sort((a, b) => a[0] - b[0]);
  return found[0]?.[1] ?? null;
}

/* -------------------------------------------- */
/*  Text preparation                            */
/* -------------------------------------------- */

/**
 * Paragraphs that open with a bold label are usually one of several versions: an army, a die result, a
 * kind of target, a disease's stage. These labels are the ones that are not.
 */
const PLAIN_LABEL = /^(?:effects?|benefits?|drawback|areas?|targets?|range|duration|usage|saving throw|special|amp|note)\b/i;
const LABELLED = /<(?:p|li)\b[^>]*>\s*(?:<p>\s*)?(?:<strong>\s*([^<]*?)\s*[:.]?\s*<\/strong>|<span class="action-glyph">\s*[123]\s*<\/span>)/gi;
/** Marks a line, and later each of its sentences, as one version among several. */
const VERSION = '§';
/** Stands where an "Activate" entry was: what follows describes using that activation. */
const ACTIVATION = '¶';

/** Replace links with tokens the sentence scanner can see, then drop the markup. */
function tokenize(html) {
  const links = [];
  const text = html
    .replace(LINK, (_match, uuid, _scope, pack, _id, label) => {
      const kind = CONDITION_PACK.test(pack) ? 'condition' : EFFECT_PACK.test(pack) ? 'effect' : null;
      if (!kind) return label ?? '';
      links.push({ kind, uuid, label: label ?? '' });
      return `⟦${links.length - 1}⟧`;
    })
    .replace(/\[\[[^\]]*\]\]\{([^}]*)\}/g, '$1')
    .replace(/\[\[\/(?:r|br|gmr)\s+([^\s\]#]+)[^\]]*\]\]/g, '$1')
    .replace(/@Damage\[[^\]]*(?:\[[^\]]*\][^\]]*)*\](?:\{([^}]*)\})?/g, 'damage')
    .replace(/@(?:Check|Template)\[([^\]]*)\](?:\{([^}]*)\})?/g, (_m, inner, label) => label ?? inner.split('|')[0])
    .replace(LABELLED, (match, label) => (label !== undefined && (PLAIN_LABEL.test(label) || HEADINGS[label.toLowerCase()]) ? match : `\n${VERSION}${(label?.match(/⟦\d+⟧/g) ?? []).join(' ')} `))
    // Rows of a random table are alternatives too.
    .replace(/<tr\b[^>]*>/gi, `\n${VERSION}`)
    .replace(/<\/td>\s*<td\b[^>]*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|li|h\d|div|td|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[’‘]/g, "'")
    .replace(/[–−]/g, '-')
    .replace(/[ \t]+/g, ' ')
    // "... or become frightened 1 (frightened 2 on a critical failure)."
    .replace(/([^.\n]*?)\s*\((?:or |plus |and )?([^().\n]*?) on a critical failure(?: instead)?\)([^.\n]*\.?)/gi, (whole, before, extra, after) => {
      if (!/\b(?:or (?:be|become|fall)|fail)/i.test(before)) return whole;
      // "Deafened for 1 minute (or 1 hour on a critical failure)": the same thing, for longer.
      if (/^(?:\d+|an?|one) (?:round|minute|hour|day)s?$/i.test(extra)) {
        const what = before.split(/\bor (?:be|become|fall)\b/i).pop().replace(/\b(?:for|until)\b.*/i, '').trim();
        return `${before}${after.replace(/([^.])$/, '$1.')} On a critical failure, the creature is ${what} for ${extra}.`;
      }
      const lasts = /\b(?:for|until|as long as)\b[^.,;]*/i;
      const shared = lasts.test(extra) ? '' : ` ${lasts.exec(after)?.[0] ?? lasts.exec(before)?.[0] ?? ''}`.trimEnd();
      return `${before}${after.replace(/([^.])$/, '$1.')} On a critical failure, the creature is ${extra}${shared}.`;
    });
  return { text, links };
}

const toSentences = (text) => text.split(/\n+/).flatMap((line) => {
  const version = line.trimStart().startsWith(VERSION);
  return line.replaceAll(VERSION, '')
    // "On a failure, ...; on a critical failure, ..." is two statements.
    .split(/(?<=[.!?])\s+|;\s+(?=(?:and )?(?:on|with) an? (?:critical )?(?:success|failure|hit)\b)/i)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (version ? VERSION + s : s));
});

/* -------------------------------------------- */
/*  Conditions inside a sentence                */
/* -------------------------------------------- */

const conditionNames = [...VALUED_CONDITIONS, ...FLAT_CONDITIONS].join('|');
/** Everyday words that only mean the condition when the text links them. */
const LINK_ONLY = new Set(['controlled', 'suppressed', 'untethered', 'invisible']);
const PLAIN = new RegExp(`\\b(${conditionNames})\\b(?:\\s+(\\d+))?`, 'gi');
/** Words that make a bare condition name a result rather than a mention ("knocked prone", "is blinded"). */
const GRANTING = /\b(?:is|are|becomes?|be|been|both|permanently|knocked|falls?|gains?|remains?|and|also|left|leaving|rendered|made|initially|the|but|lands?|becoming|being|falling)\s+(?:the\s+)?$|\bknock(?:s|ed|ing)?\s[^,.;]{0,20}$|,\s*$|^\s*$/i;

/** Wording that makes everything after it conditional. */
const HEDGE = /\b(?:if|unless|whenever|when|while|until|once|each time|every time|as long as|would|could|might|can't|cannot|can choose|may|instead of|rather than|immune|immunity|no longer|not|isn't|never|ends?|removes?|recovers?|treats?|against|already|otherwise|either|remov\w+|reduces?|decreases?|loses?|suppress\w*|counteract\w*|any|unaffected by|other than|counts?|except|or|then|increas\w*|maximum|minimum|worsens?|second|third|another|other (?:target|creature)|again|with(?:out)? the|an? (?:tech|undead|living|giant|holy|unholy|corporeal|flying|grounded) (?:target|creature))\b/i;
const SECOND_PERSON = /\b(?:you|your|yourself|casters?|allies|ally)\b[^,.;]*$/i;

/** Every condition named in a sentence, linked or plain, in reading order. */
function findConditions(sentence, links, slugOf, named) {
  const hits = [];
  for (const m of sentence.matchAll(/⟦(\d+)⟧/g)) {
    const link = links[Number(m[1])];
    if (link.kind !== 'condition') continue;
    const slug = slugOf?.(link.uuid) ?? slugify(link.label.replace(/\d+/g, ''));
    const value = Number(/\d+/.exec(link.label)?.[0] ?? /^\s+(\d+)\b(?!\s*(?:round|minute|hour|day|feet|foot|damage))/.exec(sentence.slice(m.index + m[0].length))?.[1]) || null;
    hits.push({ slug, value, uuid: link.uuid, start: m.index, end: m.index + m[0].length, linked: true });
  }
  for (const m of sentence.matchAll(PLAIN)) {
    const slug = m[1].toLowerCase();
    // The books link a condition once and write it plainly after that.
    if (LINK_ONLY.has(slug) && !(named.has(slug) && slug !== 'invisible') && !/^\s+condition\b/i.test(sentence.slice(m.index + m[0].length))) continue;
    const value = VALUED_CONDITIONS.has(slug) ? Number(m[2]) || null : null;
    const timed = slug === 'stunned' && /^\s+for\b/i.test(sentence.slice(m.index + m[0].length));
    if (VALUED_CONDITIONS.has(slug) && !value && !timed) continue;
    if (!value && !GRANTING.test(sentence.slice(0, m.index).replace(/⟦\d+⟧/g, 'x'))) continue;
    hits.push({ slug, value, uuid: null, start: m.index, end: m.index + m[0].length, linked: false });
  }
  return hits
    .filter((h) => VALUED_CONDITIONS.has(h.slug) || FLAT_CONDITIONS.has(h.slug))
    .sort((a, b) => a.start - b.start);
}

/** Inside a result, "On a failure, ..." is about a further roll. */
const SECOND_ROLL = /^\W*(?:and )?on an? (?:critical )?(?:success|failure|failed)\b/i;

/**
 * Read the grants out of one sentence.
 * @param {boolean} [again]  The sentence is about a later roll, not the one being resolved.
 */
function readSentence(marked, links, spellDuration, slugOf, named = new Set(), again = false) {
  const grants = [];
  const version = marked.startsWith(VERSION);
  const sentence = version ? marked.slice(VERSION.length) : marked;
  const effectLinks = [...sentence.matchAll(/⟦(\d+)⟧/g)]
    .map((m) => ({ link: links[Number(m[1])], index: m.index }))
    .filter((h) => h.link.kind === 'effect');
  for (const { link, index } of effectLinks) {
    const before = sentence.slice(0, index);
    grants.push({ kind: 'effect', uuid: link.uuid, name: link.label, certain: !version && !HEDGE.test(before), ...(version ? { reason: 'version' } : {}), alone: sentence.replace(/⟦\d+⟧|[\s.,;]/g, '') === '' });
  }

  const hits = findConditions(sentence, links, slugOf, named);
  for (const [i, hit] of hits.entries()) {
    const before = sentence.slice(0, hit.start).replace(/⟦\d+⟧/g, 'x');
    const after = sentence.slice(hit.end, hits[i + 1]?.start ?? sentence.length);
    const reasons = version ? ['version'] : again ? ['conditional'] : [];
    if (HEDGE.test(before.replace(/^(?:as (?:critical )?(?:success|failure)|on a (?:critical )?\w+)\b/i, ''))) reasons.push('conditional');
    if (SECOND_PERSON.test(before)) reasons.push('caster');
    if (/^\s*(?:,\s*)?\(?or\b/i.test(after) || /\bor\s*$/i.test(before)) reasons.push('choice');
    if (/^\s*(?:,\s*)?(?:but only|to|from|against|by)\b/i.test(after)) reasons.push('relative');
    if (/^[^.;)]*\bon a (?:critical|failure|failed|success|hit)\b/i.test(after)) reasons.push('conditional');
    if (/\b(?:but )?only (?:for|when|if|while|against|to)\b/i.test(after)) reasons.push('relative');
    if (hit.slug === 'suppressed' && /\beffects?\b/i.test(before)) reasons.push('conditional');
    if (/^[^,.;]*\b(?:if|unless|while|as long as|instead|when)\b/i.test(after)) reasons.push('conditional');
    if (VALUED_CONDITIONS.has(hit.slug) && !hit.value) {
      // "Stunned for 1 round" is a real rule; every other missing number is one we failed to read.
      if (!(hit.slug === 'stunned' && /^\s*for\b/i.test(after))) reasons.push('value');
    }

    // The duration that follows belongs to this condition and to the ones listed just before it.
    let duration = null;
    let wholeSpell = false;
    const natural = SELF_ENDING_CONDITIONS.has(hit.slug) || (hit.slug === 'stunned' && hit.value);
    if (!natural) {
      for (let j = i; j < hits.length && !duration; j += 1) {
        const gap = sentence.slice(hits[j].end, hits[j + 1]?.start ?? sentence.length);
        if (/\bfor (?:the )?(?:rest of the )?(?:spell's )?duration\b|\bfor as long as the spell/i.test(gap)) {
          duration = spellDuration && { ...spellDuration };
          wholeSpell = true;
        } else {
          // What follows "immune" is how long the creature is safe from the next casting.
          const clause = /\b(?:for|until|permanent(?:ly)?|this turn|that turn)\b.*/i.exec(gap.replace(/\b(?:temporarily )?immune\b.*/i, ''))?.[0] ?? '';
          duration = parseDuration(clause);
          if (!duration && /\bnext action\b/i.test(clause)) reasons.push('duration');
        }
        if (!/^\s*(?:,|and|,? and|,? also|\d|for|until)/i.test(gap)) break;
      }
      // "For 1 minute, it's stupefied 4 and slowed 1."
      duration ??= parseDuration(/(?:^|[,;]|\band)\s*(for [^,.;]{1,30}),[^;]*$/i.exec(before)?.[1] ?? '');
      if (/\bpermanently\s*$/i.test(before)) duration = { unit: 'unlimited', value: -1, expiry: null };
      if (!duration && !wholeSpell) duration = spellDuration ?? null;
    }
    grants.push({
      kind: 'condition', slug: hit.slug, value: hit.value, uuid: hit.uuid, duration,
      certain: reasons.length === 0, reason: reasons[0] ?? null, ...(wholeSpell && !duration ? { wholeSpell } : {}),
    });
  }
  return grants;
}

/* -------------------------------------------- */
/*  Whole descriptions                          */
/* -------------------------------------------- */

/** "The creature must succeed at a Reflex save or become immobilized for 1 round." */
const SAVE_OR = /^[^.]*\b(?:attempt|succeed(?:s)?(?: at| on)?|make)\b[^.,;]*\b(?:save|saving throw|fortitude|reflex|will)\b,? or (?=(?:be|become|fall|is|are)\b)/i;

/** "The target is also slowed 1 until the end of your next turn unless it succeeds at a Fortitude save." */
const UNLESS_SAVED = /,? unless (?:it|they|the (?:target|creature)) succeeds? (?:at|on) an? [^.,;]*\b(?:save|saving throw|fortitude|reflex|will)\b/i;

/** "When you critically hit a target that's taking persistent bleed damage, ..." */
const QUALIFIED_HIT = /^[^,⟦]*\bhits?\b[^,⟦]*\b(?:that|who|possessing|against|such|with the [\w-]+ trait)\b/i;

/** Which degrees of success a sentence outside an outcome block speaks about, if any. */
function inlineOutcomes(sentence) {
  const lead = sentence.replace(/^[^a-z⟦]*(?:Effects? (?=[A-Z])|In addition, )?/i, '');
  if (SAVE_OR.test(lead)) return ['failure', 'criticalFailure'];
  if (/\b(?:second|another|new|additional|subsequent)\b/i.test(lead.split(',')[0])) return null;
  if (/^(?:on|with) a critical hit\b|^(?:when(?:ever)?|if) you critically hit\b|^if (?:the|your) (?:strike|attack|spell attack)[^,]*critical(?:ly)?/i.test(lead)) return ['criticalSuccess'];
  if (/^(?:on|with) a (?:successful )?hit\b|^when you hit\b|^(?:a|any) (?:creature|target) hit by\b/i.test(lead)) return ['success', 'criticalSuccess'];
  if (/^on a critical failure\b|^(?:if|a|any|each|creatures?|targets?|the)\b[^,.]{0,60}\bcritically fail(?:s|ed)?\b/i.test(lead)) return ['criticalFailure'];
  if (/^on a (?:failure|failed save)\b|^(?:if|a|any|each|creatures?|targets?|the)\b[^,.]{0,60}\bfails?\b(?! to\b)/i.test(lead)) return ['failure', 'criticalFailure'];
  return null;
}

/** "Haste (Failure or Critical Failure)" -> the outcomes named in the brackets. */
export function outcomesFromName(name) {
  const inner = /\(([^)]*)\)\s*$/.exec(name ?? '')?.[1];
  if (!inner) return null;
  const parts = inner.split(/\s*(?:,|\/|\bor\b|\band\b)\s*/i).map((p) => HEADINGS[p.trim().toLowerCase()]).filter(Boolean);
  return parts.length ? parts : null;
}

/** Inherit from "As failure, but ...": the parent's grants, minus the ones this block restates. */
function inherit(parent, own, text) {
  if (!parent) return own;
  const clause = /\bas (?:critical )?(?:success|failure)\b[^.]*/i.exec(text)?.[0] ?? '';
  const restated = own.length ? null : parseDuration(/\b(?:for|lasts?|duration)\b.*/i.exec(clause)?.[0] ?? '');
  const inherited = parent
    .filter((p) => !own.some((o) => (o.kind === 'condition' ? o.slug === p.slug && p.kind === 'condition' : o.uuid === p.uuid)))
    .map((p) => (restated && p.kind === 'condition' && (p.duration || !(SELF_ENDING_CONDITIONS.has(p.slug) || p.slug === 'stunned')) ? { ...p, duration: restated } : { ...p }));
  for (const grant of own) {
    if (grant.kind !== 'condition') continue;
    const before = parent.find((p) => p.kind === 'condition' && p.slug === grant.slug);
    if (before?.duration && grant.usedFallback) grant.duration = before.duration;
  }
  // "As failure, but also slowed 1 for the duration", in a spell that states no duration of its own.
  for (const grant of own) {
    if (grant.wholeSpell) grant.duration = parent.find((p) => p.duration)?.duration ?? null;
  }
  return [...inherited, ...own];
}

/**
 * Parse a description.
 * @param {string} html            The raw (not enriched) description.
 * @param {object} [options]
 * @param {string} [options.duration]  The spell's own duration entry, used where the text gives none.
 * @param {(uuid: string) => string|null} [options.conditionSlug]  Looks a condition up by link, which
 *   keeps working when the link's label is translated.
 * @returns {{outcomes: Record<string, object[]>, general: object[], hasOutcomes: boolean, unaffected: string[],
 *   refersTo: Record<string, string>}}  refersTo: "As failure, ..." gives { criticalFailure: 'failure' }.
 */
export function parseDescription(html, { duration = '', conditionSlug = null } = {}) {
  // Conditions this text links somewhere, so that a later plain mention can be trusted.
  const named = new Set([...String(html ?? '').matchAll(LINK)]
    .filter((m) => CONDITION_PACK.test(m[3]))
    .map((m) => conditionSlug?.(m[1]) ?? slugify((m[5] ?? '').replace(/\d+/g, ''))));
  const spellDuration = /varies|sustained/i.test(duration) && !TIMED.test(duration) ? null : parseDuration(duration);

  // Heightened entries describe changes, not extra grants; plan.js reads them separately. Links to
  // effect items are often parked after them, so those are kept.
  const heightened = [];
  let body = String(html ?? '').replace(/<p>\s*<strong>\s*Heightened[\s\S]*?<\/p>/gi, (block) => {
    heightened.push(block);
    return (block.match(LINK) ?? []).filter((l) => /-effects\./.test(l)).map((l) => `<p>${l}</p>`).join('');
  });
  body = body.replace(/<p>\s*<strong>\s*(?:Special|(Activate)|Access|Frequency|Trigger|Requirements?|Craft Requirements?)\b[^<]*<\/strong>[\s\S]*?<\/p>/gi, (block, activation) => (
    `${activation ? `<p>${ACTIVATION}</p>` : ''}${(block.match(LINK) ?? []).filter((l) => /-effects\./.test(l)).map((l) => `<p>${l}</p>`).join('')}`
  ));

  // Starfinder grenades list what their critical specialization adds under a bare "Critical" heading.
  let specialization = '';
  body = body.replace(/<strong>\s*Critical\s*<\/strong>([\s\S]*?)(?=<\/p>|<hr|<strong>|$)/gi, (_m, text) => {
    specialization += `${text}\n`;
    return '';
  });

  const marker = /<strong>\s*(Critical Success|Critical Failure|Critical Hit|Success|Failure|Hit)\s*:?\s*<\/strong>/gi;
  const marks = [...body.matchAll(marker)].map((m) => ({
    outcome: HEADINGS[m[1].toLowerCase()], start: m.index, end: m.index + m[0].length,
  }));

  const result = { outcomes: {}, general: [], hasOutcomes: marks.length > 0, unaffected: [], refersTo: {}, heightened, specialization: [] };
  if (specialization) {
    const { text, links } = tokenize(specialization);
    result.specialization = toSentences(text).flatMap((x) => readSentence(x, links, spellDuration, conditionSlug, named))
      .map((g) => ({ ...g, certain: false, reason: 'specialization' }));
  }
  const generalText = [body.slice(0, marks[0]?.start ?? body.length)];
  const raw = {};

  for (const [i, mark] of marks.entries()) {
    let end = marks[i + 1]?.start ?? body.length;
    const rule = body.slice(mark.end, end).search(/<hr\b|<h[1-6]\b/i);
    if (rule >= 0) {
      if (i === marks.length - 1) generalText.push(body.slice(mark.end + rule, end));
      end = mark.end + rule;
    }
    let section = body.slice(mark.end, end);
    if (i === marks.length - 1) {
      // A trailing paragraph holding nothing but an effect link belongs to the spell as a whole.
      section = section.replace(/<p>\s*@UUID\[[^\]]*-effects\.[^\]]*\](?:\{[^}]*\})?\s*<\/p>/g, (link) => {
        generalText.push(link);
        return '';
      });
    }
    const { text, links } = tokenize(section);
    // A second set of the same headings describes a follow-up save, not the first one.
    if (raw[mark.outcome]) continue;
    const grants = toSentences(text).flatMap((s) => readSentence(s, links, spellDuration, conditionSlug, named, SECOND_ROLL.test(s)));
    for (const g of grants) if (g.kind === 'condition' && g.duration === spellDuration) g.usedFallback = true;
    if (/\bunaffected\b/i.test(text)) result.unaffected.push(mark.outcome);
    raw[mark.outcome] = { text: text.trim(), grants };
  }

  const resolve = (outcome, seen = new Set()) => {
    const entry = raw[outcome];
    if (!entry || seen.has(outcome)) return [];
    seen.add(outcome);
    const ref = (/^\W*(?:same )?as (?:a )?(critical success|critical failure|success|failure)\b/i.exec(entry.text)
      ?? /\b(?:takes?|suffers?) the (?:effects? of an? )?(success|failure)\b/i.exec(entry.text))?.[1];
    if (ref) result.refersTo[outcome] = HEADINGS[ref.toLowerCase()];
    return ref ? inherit(resolve(HEADINGS[ref.toLowerCase()], seen), entry.grants, entry.text) : entry.grants;
  };
  for (const outcome of Object.keys(raw)) result.outcomes[outcome] = resolve(outcome);
  // The core rules: where no critical result is listed, the ordinary one applies.
  for (const [critical, ordinary] of [['criticalFailure', 'failure'], ['criticalSuccess', 'success']]) {
    if (!raw[ordinary] || raw[critical]) continue;
    result.outcomes[critical] = result.outcomes[ordinary];
    result.refersTo[critical] = ordinary;
    if (result.unaffected.includes(ordinary)) result.unaffected.push(critical);
  }

  const { text, links } = tokenize(generalText.join('\n'));
  let activated = false;
  const add = (grant) => result.general.push(activated ? { ...grant, activated } : grant);
  for (const sentence of toSentences(text)) {
    if (sentence.includes(ACTIVATION)) { activated = true; continue; }
    const outcomes = inlineOutcomes(sentence);
    if (UNLESS_SAVED.test(sentence)) {
      const claim = sentence.replace(UNLESS_SAVED, '').replace(/^([^a-z⟦]*)(?:on|with) a (?:critical )?hit\b[^,⟦]*,/i, '$1');
      for (const g of readSentence(claim, links, spellDuration, conditionSlug, named)) add({ ...g, on: ['failure', 'criticalFailure'] });
      continue;
    }
    if (outcomes) {
      // Only the opening clause is the trigger; judge the rest of the sentence on its own.
      let rest = SAVE_OR.test(sentence) ? sentence.replace(SAVE_OR, '') : sentence.replace(/^[^,⟦]*?\b(?:critically fails?|critically failed|fails?|critical failure|failure|failed save|critical hit|hit)\b[^,⟦]{0,60}?(?:,|\b(?=(?:is|are|becomes?|also|takes?|gains?|must)\b))/i, '');
      if (sentence.startsWith(VERSION) && !rest.startsWith(VERSION)) rest = VERSION + rest;
      const qualified = !SAVE_OR.test(sentence) && QUALIFIED_HIT.test(sentence);
      for (const g of readSentence(rest, links, spellDuration, conditionSlug, named)) add({ ...g, on: outcomes, ...(qualified ? { certain: false, reason: 'conditional' } : {}) });
      continue;
    }
    for (const g of readSentence(sentence, links, spellDuration, conditionSlug, named)) add(g);
  }
  // "Off-guard for 1 round. On a critical failure, off-guard for 3 rounds": the closer entry wins.
  for (const critical of ['criticalFailure', 'criticalSuccess']) {
    const own = result.general.filter((g) => g.certain && g.kind === 'condition' && g.on?.length === 1 && g.on[0] === critical);
    for (const g of result.general) {
      if (g.on?.length > 1 && own.some((o) => o.slug === g.slug)) g.on = g.on.filter((o) => o !== critical);
    }
  }
  for (const list of [result.general, ...Object.values(result.outcomes)]) for (const g of list) { delete g.usedFallback; delete g.wholeSpell; }
  return result;
}

/* -------------------------------------------- */
/*  Heightening and targets                     */
/* -------------------------------------------- */

/** The ways a heightened entry words a new duration; each captures what follows. */
const NEW_DURATION = [
  /\bduration\b(?: of the spell)?(?! of the)[^.]*?\b(?:increases? to|increases (?=until)|is|lasts?|becomes)\b([^.;]*)/i,
  /\bduration (?:to|of)\b([^.;]*)/i,
  /\b(?:the|this) (?:spell|effects?) lasts?\b([^.;]*)/i,
];

/** The rank a heightened entry starts at, or 0 for "+1" style entries. */
const heightenedAt = (block) => Number(/Heightened \((\d+)(?:st|nd|rd|th)/i.exec(block)?.[1]) || 0;

/**
 * Does an entry that applies at this rank change what the results of the roll are? ("On a critical
 * failure, the target is Controlled for up to 1 minute.")
 */
export function changesResults(heightened, rank) {
  return heightened.some((block) => {
    const at = heightenedAt(block);
    if (!at || at > rank) return false;
    const { text, links } = tokenize(block);
    if (!/\bon a (?:critical )?(?:success|failure|hit)\b|\bcritically fail|\bwould become\b/i.test(text)) return false;
    return links.some((l) => l.kind === 'condition') || new RegExp(`\\b(?:${conditionNames})\\b`, 'i').test(text);
  });
}

/** The duration a heightened entry gives the spell at this rank, or null when the base one stands. */
export function heightenedDuration(heightened, rank) {
  let best = null;
  for (const block of heightened) {
    const at = heightenedAt(block);
    if (!at || at > rank || (best && at < best.at)) continue;
    const { text } = tokenize(block);
    const clause = NEW_DURATION.map((pattern) => pattern.exec(text)?.[1]).find(Boolean);
    if (!clause) continue;
    const duration = /daily preparations/i.test(clause)
      ? { unit: 'days', value: 1, expiry: 'turn-start' }
      : parseDuration(clause.split(/,| and /)[0]);
    if (duration) best = { at, duration };
  }
  return best?.duration ?? null;
}

/**
 * "Heightened (3rd) The spell's range is touch and it targets 1 willing creature": whom a spell that is
 * otherwise cast on oneself can reach at this rank. Null when it stays with the caster.
 */
export function heightenedTargets(heightened, rank) {
  let best = null;
  for (const block of heightened) {
    const at = heightenedAt(block);
    if (!at || at > rank || (best && at < best.at)) continue;
    const m = /\b(?:targets?|target changes to) (?:up to )?(\d+|one|two|three|four|five|six|seven|eight|nine|ten) (additional )?[^.]{0,20}\bcreatures?\b/i.exec(tokenize(block).text);
    if (m) best = { at, max: toNumber(m[1]) + (m[2] ? 1 : 0) };
  }
  return best && { type: 'creatures', max: best.max, willing: true, orSelf: true };
}

/** The rank from which a named variant ("8 hours", "3rd Rank", "Heightened") applies, or null. */
export function variantRank(name, heightened) {
  const inner = /\(([^)]*)\)\s*$/.exec(name ?? '')?.[1]?.toLowerCase();
  if (!inner) return null;
  const direct = /^(\d+)(?:st|nd|rd|th)[ -]rank$/.exec(inner);
  if (direct) return Number(direct[1]);
  for (const block of heightened) {
    const at = Number(/Heightened \((\d+)(?:st|nd|rd|th)/i.exec(block)?.[1]);
    if (at && (inner === 'heightened' || (/^\d+ \w+$/.test(inner) && tokenize(block).text.toLowerCase().includes(inner)))) return at;
  }
  return null;
}

/**
 * Who a "Targets" entry means.
 * @returns {{type: 'self'|'creatures'|'object'|'none', max: number, willing: boolean, orSelf: boolean, own?: boolean}}
 */
export function parseTargets(text) {
  const value = String(text ?? '').trim().toLowerCase();
  if (!value) return { type: 'none', max: Infinity, willing: false, orSelf: false };
  if (/^(?:you|self|yourself|the caster)$/.test(value)) return { type: 'self', max: 1, willing: false, orSelf: true };
  const orSelf = /\byou(?:rself)?\b(?!r)/.test(value) && !/other than you/.test(value) && !/held by you|you're wielding|you wield/.test(value);
  const willing = /\bwilling\b|\bally\b|\ballies\b|\byour\b/.test(value);
  const object = /\b(?:weapon|shield|object|item|armor|door|lock|container|stones?|ammunition|poison|vehicle|wall|structure|corpse|staff)\b/.test(value)
    && !/^(?:up to )?(?:\d+|one|you)?\s*(?:willing |living |undead )*(?:creature|ally)/.test(value);
  // "1 weapon you're wielding": whoever is targeted, it is the caster's.
  const own = object && /\byou(?:'re| are)? (?:wield(?:ing)?|hold(?:ing)?)\b/.test(value);
  const count = /\b(?:up to |1 to |1 or )?(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/.exec(value.replace(/1 (?:to|or) /, ''));
  // "1 ally and 1 enemy"
  const pair = /^(?:1|one) (?:willing )?(?:ally|creature)\b[^,]* and (?:1|one) (?:enemy|creature|within)\b/.test(value);
  const max = pair ? 2 : /or more|any number|in (?:the )?area/.test(value) ? Infinity : (toNumber(count?.[1]) || Infinity) + (/^you and (?:up to )?/.test(value) ? 1 : 0);
  return { type: object ? 'object' : 'creatures', max, willing: willing || object, orSelf, ...(own ? { own } : {}) };
}
