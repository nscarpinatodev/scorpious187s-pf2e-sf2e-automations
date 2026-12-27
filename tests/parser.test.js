import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPlan, checkAfterHit, isBeneficial, listChecks } from '../scripts/plan.js';
import { heightenedDuration, heightenedTargets, parseDescription, parseDuration, parseTargets } from '../scripts/parser.js';
import { compendiumSlug, runeSlugs } from '../scripts/riders.js';

const cond = (slug, label) => `@UUID[Compendium.pf2e.conditionitems.Item.${slug}]{${label}}`;
const eff = (id, name) => `@UUID[Compendium.pf2e.spell-effects.Item.${id}]{Spell Effect: ${name}}`;
const outcomes = (o) => Object.entries(o).map(([k, v]) => `<p><strong>${k}</strong> ${v}</p>`).join('\n');
const spell = (name, description, system = {}) => ({ name, type: 'spell', system: { description: { value: description }, traits: { value: [] }, ...system } });
const will = { defense: { save: { statistic: 'will' } } };
const effects = (map) => (uuid) => map[uuid.split('.').at(-1)] ?? null;
const effect = (name, rules = [], duration = { unit: 'minutes', value: 1 }) => ({ name: `Spell Effect: ${name}`, system: { rules, duration } });
const brief = (plan) => plan.grants.map((g) => `${g.trigger}:${(g.outcomes ?? []).join('+')}>${g.recipient} ${g.certain ? 'auto' : g.reason} ${g.slug}${g.value ? ` ${g.value}` : ''}`);

test('durations', () => {
  assert.deepEqual(parseDuration('for 1 round'), { unit: 'rounds', value: 1, expiry: 'turn-start' });
  assert.equal(parseDuration('for 1 week').value, 7);
  assert.equal(parseDuration('for 1d4 rounds').formula, '1d4');
  assert.deepEqual(parseDuration('until the end of its next turn'), { unit: 'rounds', value: 1, expiry: 'turn-end', anchor: 'target', edge: 'end' });
  assert.equal(parseDuration('until its next turn begins').edge, 'start');
  assert.equal(parseDuration('until the start of your next turn').anchor, 'origin');
  assert.equal(parseDuration('permanently').unit, 'unlimited');
  assert.equal(parseDuration('until it Escapes'), null);
});

test('a duration does not spill onto conditions that end by themselves', () => {
  const { outcomes: o } = parseDescription(outcomes({ 'Critical Failure': `The target is ${cond('fr', 'Frightened 3')} and ${cond('fl', 'Fleeing')} for 1 round.` }));
  assert.deepEqual(o.criticalFailure.map((g) => [g.slug, g.value, g.duration?.value ?? null]), [['frightened', 3, null], ['fleeing', null, 1]]);
});

test('a duration covers every condition listed before it', () => {
  const { outcomes: o } = parseDescription(outcomes({ Failure: `The target is ${cond('e', 'Enfeebled 3')} and ${cond('s', 'Stupefied 3')} for 1 minute.` }));
  assert.deepEqual(o.failure.map((g) => g.duration.unit), ['minutes', 'minutes']);
});

test('"As failure, but" inherits and overrides', () => {
  const { outcomes: o } = parseDescription(outcomes({
    Failure: `The target is ${cond('s', 'Slowed 1')} for 1 minute and ${cond('p', 'Prone')}.`,
    'Critical Failure': `As failure, but the target is ${cond('s', 'Slowed 2')}.`,
  }));
  assert.deepEqual(o.criticalFailure.map((g) => `${g.slug} ${g.value}`).sort(), ['prone null', 'slowed 2']);
});

test('plain-text conditions count, passing mentions do not', () => {
  const { outcomes: o } = parseDescription(outcomes({ Failure: 'The target is Blinded for 1 minute.', Success: 'You can Strike a prone target.' }));
  assert.deepEqual(o.failure.map((g) => g.slug), ['blinded']);
  assert.deepEqual(o.success, []);
});

test('wording that depends on something is never certain', () => {
  for (const text of [
    `If the target is undead, it is ${cond('s', 'Slowed 1')}.`,
    `The target is ${cond('c', 'Clumsy 1')} or ${cond('e', 'Enfeebled 1')}.`,
    `You become ${cond('i', 'Invisible')}.`,
    `The target is ${cond('o', 'Off-Guard')} to you.`,
    `The target can't be ${cond('f', 'Fleeing')}.`,
    `The target must succeed at a save or be ${cond('b', 'Blinded')} for 1 round.`,
    `The condition increases to a maximum of ${cond('s', 'Slowed 3')}.`,
    `The target is ${cond('b', 'Blinded')} for 1 round on a critical failure.`,
    `<table><tr><td>1</td><td>The target is ${cond('p', 'Prone')}</td></tr></table>`,
  ]) {
    const { outcomes: o } = parseDescription(`<p><strong>Failure</strong> ${text}</p>`);
    assert.ok(o.failure.length, text);
    assert.equal(o.failure.some((g) => g.certain && g.slug !== 'enfeebled'), false, text);
  }
});

test('basic saves with a sentence about failing', () => {
  const plan = buildPlan(spell('Void Warp', `<p>Damage with a basic Fortitude save. On a critical failure, the target is also ${cond('e', 'Enfeebled 1')} until the start of your next turn.</p>`, { defense: { save: { statistic: 'fortitude' } } }), { resolve: () => null });
  assert.deepEqual(brief(plan), ['save:criticalFailure>target auto enfeebled 1']);
});

test('no-save spells go to targets, or to the caster', () => {
  const resolve = effects({ h: effect('Haste'), f: effect('Form'), a: effect('Bless', [{ key: 'Aura' }]) });
  assert.deepEqual(brief(buildPlan(spell('Haste', `<p>${cond('q', 'Quickened')} condition.</p><p>${eff('h', 'Haste')}</p>`, { target: { value: '1 creature' } }), { resolve })), ['cast:>target auto spell-effect-haste']);
  assert.match(brief(buildPlan(spell('Form', `<p>${eff('f', 'Form')}</p>`), { resolve }))[0], />self auto/);
  assert.match(brief(buildPlan(spell('Bless', `<p>${eff('a', 'Bless')}</p>`, { target: { value: 'you and allies in the area' }, area: { type: 'emanation', value: 15 } }), { resolve }))[0], />self auto/);
});

test('a save spell never puts the caster\'s reward on its victim', () => {
  const boon = effect('Mask', [{ key: 'FlatModifier', value: 1, selector: 'will' }]);
  assert.equal(isBeneficial(boon), true);
  assert.equal(isBeneficial(effect('Curse', [{ key: 'FlatModifier', value: -1, selector: 'will' }])), false);
  const plan = buildPlan(spell('Mask', `${outcomes({ Failure: 'The target is shaken.' })}<p>${eff('m', 'Mask')}</p>`, will), { resolve: effects({ m: boon }) });
  assert.deepEqual(brief(plan), ['card:>self benefit spell-effect-mask']);
});

test('effect variants follow the degree of success', () => {
  const resolve = effects({ s: effect('Syn (Success)'), f: effect('Syn (Failure)') });
  const plan = buildPlan(spell('Syn', outcomes({ 'Critical Success': 'The target is unaffected.', Success: eff('s', 'Syn (Success)'), Failure: eff('f', 'Syn (Failure)'), 'Critical Failure': `As failure, and the target is ${cond('st', 'Stunned 2')}.` }), will), { resolve });
  assert.deepEqual(brief(plan), ['save:success>target auto spell-effect-syn-success', 'save:failure+criticalFailure>target auto spell-effect-syn-failure', 'save:criticalFailure>target auto stunned 2']);
});

test('"As failure" uses the nearest version of an effect, wherever its link is', () => {
  const resolve = effects({ s: effect('Curse (Success)'), f: effect('Curse (Failure)') });
  const links = `<hr>${eff('s', 'Curse (Success)')} ${eff('f', 'Curse (Failure)')}`;
  const text = { 'Critical Success': 'The target is unaffected.', Success: 'Cursed for 10 minutes.', Failure: 'As success, but permanent.', 'Critical Failure': 'As failure, but worse.' };
  const expected = ['save:success>target auto spell-effect-curse-success', 'save:failure+criticalFailure>target auto spell-effect-curse-failure'];
  assert.deepEqual(brief(buildPlan(spell('Curse', outcomes(text) + links, will), { resolve })), expected);
  text.Success += eff('s', 'Curse (Success)');
  text.Failure += eff('f', 'Curse (Failure)');
  assert.deepEqual(brief(buildPlan(spell('Curse', outcomes(text), will), { resolve })), expected);
});

test('an effect that offers several results brings its own conditions for each', () => {
  const uuid = 'Compendium.pf2e.conditionitems.Item.st';
  const choices = ['failure', 'criticalFailure'].map((o) => ({ label: `PF2E.Check.Result.Degree.Check.${o}`, value: o }));
  const syn = effect('Syn (Failure)', [{ key: 'ChoiceSet', choices }, { key: 'GrantItem', uuid }]);
  const plan = buildPlan(spell('Syn', outcomes({ Failure: eff('f', 'Syn (Failure)'), 'Critical Failure': `As failure, and the target is ${cond('st', 'Stunned 2')}.` }), will), {
    resolve: effects({ f: syn }), conditionSlug: (u) => (u === uuid ? 'stunned' : null),
  });
  assert.deepEqual(brief(plan), ['save:failure+criticalFailure>target auto spell-effect-syn-failure']);
});

test('a missing critical entry uses the ordinary result', () => {
  const plan = buildPlan(spell('Foil', outcomes({ Success: 'Nothing.', Failure: `The target is ${cond('b', 'Blinded')} for 1 round.` }), will), { resolve: () => null });
  assert.deepEqual(plan.grants.map((g) => g.outcomes.join()), ['failure', 'criticalFailure']);
});

test('conditions an effect item already grants are not applied twice', () => {
  const uuid = 'Compendium.pf2e.conditionitems.Item.cl';
  const plan = buildPlan(spell('Mud', `${outcomes({ Failure: `The target is ${cond('cl', 'Clumsy 1')}. ${eff('m', 'Mud')}` })}`, will), {
    resolve: effects({ m: effect('Mud', [{ key: 'GrantItem', uuid }]) }), conditionSlug: (u) => (u === uuid ? 'clumsy' : null),
  });
  assert.deepEqual(brief(plan), ['save:failure+criticalFailure>target auto spell-effect-mud']);
});

test('consumables, bombs and grenades', () => {
  const resolve = effects({ p: { name: 'Effect: Tonic', system: { rules: [], duration: {} } } });
  const link = '<p>@UUID[Compendium.pf2e.equipment-effects.Item.p]{Effect: Tonic}</p>';
  const item = (type, category, traits, text) => ({ name: 'Tonic', type, system: { category, traits: { value: traits }, description: { value: text } } });
  assert.deepEqual(brief(buildPlan(item('consumable', 'potion', [], link), { resolve })), ['use:>self auto effect-tonic']);
  assert.match(brief(buildPlan(item('consumable', 'snare', [], link), { resolve }))[0], /^card:>self manual/);
  assert.deepEqual(brief(buildPlan(item('weapon', 'martial', ['bomb'], `<p>On a critical hit, the target is ${cond('s', 'Sickened 2')}.</p>`), { resolve })), ['strike:criticalSuccess>target auto sickened 2']);
  assert.deepEqual(brief(buildPlan(item('weapon', 'simple', ['grenade'], `<p><strong>Failure</strong> ${cond('s', 'Stupefied 1')} for 1 round</p><p><strong>Critical</strong> stupefied 1 for 2 rounds</p><hr><p>Damage with a @Check[will|against:class|basic] save.</p>`), { resolve })), [
    'save:failure>target auto stupefied 1', 'save:criticalFailure>target auto stupefied 1', 'save:criticalFailure>target specialization stupefied 1',
  ]);
  assert.deepEqual(brief(buildPlan(item('weapon', 'simple', ['grenade'], `<p><strong>Critical</strong> ${cond('c', 'Clumsy 1')} for 1 minute</p>`), { resolve })), ['save:criticalFailure>target specialization clumsy 1']);
});

test('heightened durations', () => {
  const html = `<p>${eff('f', 'Fly')}</p><p><strong>Heightened (7th)</strong> The duration increases to 1 hour.</p>`;
  const { heightened } = parseDescription(html);
  assert.equal(heightenedDuration(heightened, 4), null);
  assert.deepEqual(heightenedDuration(heightened, 7), { unit: 'hours', value: 1, expiry: 'turn-start' });
  const fly = (rank) => buildPlan(spell('Fly', html, { target: { value: '1 creature' }, duration: { value: '5 minutes' } }), { resolve: effects({ f: effect('Fly', [], { unit: 'minutes', value: 5 }) }), rank }).grants[0].duration;
  assert.equal(fly(4), null);
  assert.equal(fly(7).unit, 'hours');
});

test('heightened entries word a new duration in many ways', () => {
  const at = (rank, text) => heightenedDuration([`<p><strong>Heightened (4th)</strong> ${text}</p>`], rank);
  assert.equal(at(3, 'The spell lasts 1 minute.'), null);
  for (const [text, value, unit] of [
    ['The spell lasts 1 minute, but it does not end if the target attacks.', 1, 'minutes'],
    ['The effects last for 2 rounds.', 2, 'rounds'],
    ['Increase the duration to 1 hour.', 1, 'hours'],
    ['This spell has a duration of 8 hours.', 8, 'hours'],
    ['The duration of the spell is 1 hour, and you can target up to five creatures.', 1, 'hours'],
    ['The spell lasts until your next daily preparations.', 1, 'days'],
  ]) assert.deepEqual([at(4, text)?.value, at(4, text)?.unit], [value, unit], text);
  assert.equal(at(4, 'You can talk to the target for the duration of the trance, up to 10 minutes.'), null);
});

test('heightening changes conditions too, and rewritten results are only offered', () => {
  const vine = spell('Vine', `<p><strong>Success</strong> ${cond('i', 'Immobilized')} for 1 round.</p><p><strong>Heightened (4th)</strong> The effects last for 1 minute.</p>`, { traits: { value: ['attack'] } });
  const unit = (rank) => buildPlan(vine, { resolve: () => null, rank }).grants[0].duration.unit;
  assert.deepEqual([unit(1), unit(4)], ['rounds', 'minutes']);
  const visage = spell('Visage', `${outcomes({ Failure: `The foe is ${cond('f', 'Frightened 1')}.` })}<p><strong>Heightened (5th)</strong> Foes are ${cond('f', 'Frightened 2')} on a failure.</p>`, will);
  const first = (rank) => buildPlan(visage, { resolve: () => null, rank }).grants[0];
  assert.deepEqual([first(3).certain, first(5).certain, first(5).reason], [true, false, 'heightened']);
});

test('targets', () => {
  assert.deepEqual(parseTargets('1 creature'), { type: 'creatures', max: 1, willing: false, orSelf: false });
  assert.equal(parseTargets('up to 5 willing creatures').max, 5);
  assert.equal(parseTargets('6 creatures').max, 6);
  assert.equal(parseTargets('you and up to 5 willing creatures').max, 6);
  assert.equal(parseTargets('you or 1 ally').orSelf, true);
  assert.equal(parseTargets('1 creature other than yourself').orSelf, false);
  assert.equal(parseTargets('one weapon held by you or a willing ally').type, 'object');
  assert.equal(parseTargets('you').type, 'self');
  assert.equal(parseTargets('enemies in the area').max, Infinity);
});

test('the turn in progress is told apart from the next one', () => {
  assert.equal(parseDuration('until the end of its turn').now, true);
  assert.equal(parseDuration('until the end of its next turn').now, undefined);
  assert.equal(parseDuration('until the end of your turn').value, 0);
  assert.equal(parseDuration('until the next time you make your daily preparations').unit, 'days');
});

test('"succeed at a save or become ..." is a failed save', () => {
  const text = `Each creature must succeed at a @Check[fortitude|dc:20] save or become ${cond('d', 'Dazzled')} for 1 round (or ${cond('b', 'Blinded')} on a critical failure).`;
  const plan = buildPlan({ name: 'Flash', type: 'equipment', system: { description: { value: `<p>${text}</p>` } } }, { resolve: () => null });
  assert.deepEqual(brief(plan), ['save:failure+criticalFailure>target auto dazzled', 'save:criticalFailure>target auto blinded']);
  assert.deepEqual(plan.grants.map((g) => g.duration?.value), [1, 1]);
});

test('one of several labelled versions is offered, not applied', () => {
  const plan = buildPlan(spell('Army', `<p><strong>Undead</strong> The target is ${cond('s', 'Slowed 1')}.</p>`, will), { resolve: () => null });
  assert.ok(plan.grants.every((g) => !g.certain));
  const plain = buildPlan(spell('Plain', `<p><strong>Effect</strong> Each creature that fails its save is ${cond('s', 'Slowed 1')}.</p>`, will), { resolve: () => null });
  assert.ok(plain.grants.some((g) => g.certain));
});

test('degrees listed before the only save belong to the attack', () => {
  const plan = buildPlan({ name: 'Gun', type: 'consumable', system: { description: { value: `<p><strong>Success</strong> The target is ${cond('c', 'Confused')} for 1 minute, but can attempt a @Check[will|dc:25] save each turn.</p>` } } }, { resolve: () => null });
  assert.equal(plan.save, null);
  assert.ok(plan.grants.every((g) => !g.certain));
});

test('"As failure, and permanently deafened"', () => {
  const { outcomes: o } = parseDescription(outcomes({ Failure: `The target is ${cond('d', 'Deafened')} for 1 minute.`, 'Critical Failure': 'The target is permanently deafened.' }));
  assert.deepEqual(o.criticalFailure.map((g) => [g.slug, g.duration.unit]), [['deafened', 'unlimited']]);
});

test('spells that reach others when heightened', () => {
  const blocks = ["<p><strong>Heightened (3rd)</strong> The spell's range is touch and it targets 1 willing creature.</p>"];
  assert.equal(heightenedTargets(blocks, 2), null);
  assert.deepEqual(heightenedTargets(blocks, 3), { type: 'creatures', max: 1, willing: true, orSelf: true });
  assert.equal(heightenedTargets(['<p><strong>Heightened (9th)</strong> You can target up to five additional willing creatures.</p>'], 9).max, 6);
});

test('a weapon in hand is the caster\'s, whoever is targeted', () => {
  assert.equal(parseTargets("1 weapon you're wielding").own, true);
  assert.equal(parseTargets('1 creature').own, undefined);
});

test('one ally and one enemy are two targets', () => {
  assert.equal(parseTargets('1 ally and 1 enemy').max, 2);
  assert.equal(parseTargets('1 creature').max, 1);
});

test('corrections', () => {
  const bomb = (name) => buildPlan({
    name, type: 'weapon', system: { traits: { value: ['bomb'] }, description: { value: `<p>On a hit, the target takes a penalty, or becomes ${cond('s', 'Sickened 1')} on a critical hit.</p><p>@UUID[Compendium.pf2e.equipment-effects.Item.sb]{Effect: Sulfur Bomb}</p>` } },
  }, { resolve: effects({ sb: effect('Sulfur Bomb') }) });
  assert.deepEqual(brief(bomb('Sulfur Bomb (Lesser)')).sort(), ['strike:criticalSuccess>target auto sickened 1', 'strike:success>target auto spell-effect-sulfur-bomb']);
  const lay = buildPlan(spell('Lay on Hands', `<p>${eff('l', 'Lay on Hands')}</p>`, { target: { value: '1 willing living creature' } }), { resolve: effects({ l: effect('Lay on Hands') }) });
  assert.equal(lay.grants[0].others, true);
  const rune = buildPlan({ name: 'Invisibility', type: 'equipment', system: { description: { value: '' } } }, { resolve: () => null });
  assert.equal(rune.grants.length, 0);
});

/* Runes, upgrades and ammunition */

const gear = (type, name, html, links = {}) => buildPlan({ name, type, system: { traits: { value: [] }, description: { value: html } } }, { resolve: effects(links) });

test('"slowed 1 unless it succeeds at a save" waits for the save', () => {
  const frost = gear('equipment', 'Frost', `<p>It deals an additional 1d6 cold damage. On a critical hit, the target is also ${cond('s', 'Slowed 1')} until the end of your next turn unless it succeeds at a @Check[fortitude|dc:24|name:Frost Rune|showDC:all] save.</p>`);
  assert.deepEqual(brief(frost), ['save:failure+criticalFailure>target auto slowed 1']);
  assert.equal(frost.grants[0].duration.anchor, 'origin');
  assert.deepEqual(checkAfterHit(frost.checks, 'criticalSuccess'), { save: 'fortitude', dc: 24, label: 'Frost Rune', critical: true, traits: [], options: [] });
  assert.equal(checkAfterHit(frost.checks, 'success'), null);
  assert.equal(checkAfterHit(frost.checks, 'failure'), null);
});

test('a longer duration on a critical failure', () => {
  const { grants } = gear('equipment', 'Thundering', `<p>On a critical hit, the target must succeed at a @Check[fortitude|dc:24] save or be ${cond('d', 'Deafened')} for 1 minute (or 1 hour on a critical failure).</p>`);
  assert.deepEqual(grants.map((g) => [g.outcomes.join(), g.slug, g.duration.unit, g.certain]), [['failure', 'deafened', 'minutes', true], ['criticalFailure', 'deafened', 'hours', true]]);
});

test('"when you critically hit"', () => {
  assert.deepEqual(brief(gear('equipment', 'Fearsome', `<p>When you critically hit with this weapon, the target becomes ${cond('f', 'Frightened 1')}.</p>`)), ['strike:criticalSuccess>target auto frightened 1']);
  const { grants } = gear('equipment', 'Bloodthirsty', `<p>When you critically hit a target that's taking persistent bleed damage, your target becomes ${cond('d', 'Drained 1')}.</p>`);
  assert.deepEqual(grants.map((g) => [g.trigger, g.certain, g.reason]), [['strike', false, 'conditional']]);
});

test('ammunition affects what it hits, even when that is a boon', () => {
  const shot = gear('ammo', 'Life Shot (Minor)', `<p>A creature hit gains a bonus.</p><p>@UUID[Compendium.pf2e.equipment-effects.Item.l]{Effect: Life Shot}</p>`, { l: effect('Life Shot', [{ key: 'FlatModifier', selector: 'saving-throw', value: 1 }]) });
  assert.deepEqual(shot.grants.filter((g) => g.trigger === 'strike').map((g) => [g.certain, g.recipient, g.outcomes.join()]), [[true, 'target', 'success,criticalSuccess']]);
});

test('checks that follow any hit, and ones only for critical hits', () => {
  const checks = listChecks('<p>A creature hit must attempt a @Check[fortitude|dc:19] save. On a critical hit, increase the DC by 2 (@Check[type:fortitude|dc:21]). Then a @Check[flat|dc:8].</p>');
  assert.equal(checks.length, 2);
  assert.equal(checkAfterHit(checks, 'success').dc, 19);
  assert.equal(checkAfterHit(checks, 'criticalSuccess').dc, 21);
});

test('the Nightmare rune is not the Nightmare spell', () => {
  assert.equal(buildPlan(spell('Nightmare', '<p>Bad dreams.</p>'), { resolve: () => null }).grants.length, 0);
  assert.deepEqual(brief(gear('equipment', 'Nightmare', '<p>Bad dreams.</p>')), ['strike:criticalSuccess>target auto stupefied 1']);
});

test('rune names', () => {
  assert.equal(compendiumSlug('greater-thundering'), 'thundering-greater');
  assert.equal(compendiumSlug('ghost-touch'), 'ghost-touch');
  assert.equal(compendiumSlug('greater-disrupting'), 'vitalizing-greater');
  assert.deepEqual(runeSlugs(['item:rune:property:frost', 'item:rune:striking'], { system: { runes: { property: ['frost', 'greaterThundering'] } } }), ['frost', 'greater-thundering']);
});

test('suppressing an effect is not suppressing the target; thawing time is not a duration', () => {
  const painter = gear('ammo', 'Painter Ammunition', `<p>If you critically hit the target, it has any invisibility ${cond('s', 'Suppressed')} until the start of your next turn.</p>`);
  assert.equal(painter.grants.length, 0);
  const cryolizer = gear('equipment', 'Cryolizer', `<p><strong>Effect</strong> The target must succeed at a @Check[fortitude|dc:31] save or be frozen solid, ${cond('p', 'Paralyzed')} until it's thawed (using a medkit and substantial hot water for an hour), instead of dying.</p>`);
  assert.deepEqual(cryolizer.grants.map((g) => [g.slug, g.duration]), [['paralyzed', null]]);
});
