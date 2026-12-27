# Scorpious187's PF2e/SF2e Automations

Cast a spell, roll a save, throw a bomb or drink a potion, and what the rules text says happens to
people actually happens to them. Buffs land on their targets, *Fear* hands out the right Frightened
value for the degree of success, and everything wears off when it should.

Works in both the **Pathfinder Second Edition** (`pf2e`) and **Starfinder Second Edition** (`sf2e`)
systems on Foundry VTT **v14**.

## How it decides

There is no hand-made list of supported spells. The module reads each spell's and item's own
description: the effects and conditions it links, which degree of success they sit under, how long
they last and who they are for. Homebrew works too if it is written like the official content;
linked effect items must be in a compendium whose name ends in "effects".

- **What the text states plainly is applied for you.** "**Failure** The target is Frightened 2."
- **What the text leaves open becomes a button** on the chat card, with a tooltip saying why: "if the
  target is undead", "Clumsy 1 or Enfeebled 1", "Off-Guard to you", an effect you activate later.

With the current systems that covers:

| | Applied automatically | Some automatic, some buttons | Buttons only |
|---|---|---|---|
| PF2e spells | 549 | 95 | 383 |
| PF2e items | 676 | 100 | 596 |
| SF2e spells | 143 | 33 | 76 |
| SF2e items | 91 | 17 | 73 |

Everything else (pure damage, healing, utility) has no effect or condition to apply.

## What it does

- **Spells without a roll**: target the creatures, then cast. No target? A spell that can affect its
  caster goes to the caster; otherwise you get a button that uses whoever you target next.
- **Saves and spell attacks**: the result is applied when the roll is made. Rerolls (Hero Points
  included) take back the first result before applying the second.
- **Grenades and Area Fire**, **bombs and Strikes**: including "on a critical hit" riders. Critical
  specialization effects are offered as a button, since not everyone has them.
- **Property runes, weapon upgrades and special ammunition**: what they do on a hit or a critical hit is
  applied with the Strike, and named on its card. If the target has to save first (*Frost*,
  *Thundering*, *Flashbang Ammunition*), the card gets a button for that save. An enemy's attack counts
  too if it was made from a weapon on its sheet.
- **Potions, elixirs, serums, medpatches**: affect whoever uses them, or the one ally you have
  targeted.
- **Rules it keeps to**: immunities (to the condition, or to mental, fear, magic and so on), no
  stacking of the same effect, a stronger version is never replaced by a weaker one, durations follow
  the heightened rank and count on the correct creature's turn.
- **Undo**: every result on the card has an ✕ that puts things back the way they were.
- **Prompts go to the caster**: *Resist Energy* asks the player who cast it, not the GM.
- **Marks**: effects that work against one creature (*Vindicator's Mark*, *Forbidding Ward*) mark the one
  the caster had targeted.
- **Areas**: place the spell's area from its card, press Apply with nothing targeted, and it goes to
  every creature inside.
- **Nothing leaks**: players only see a creature's name on the card if the token shows it to them, and
  an unidentified item's effect stays unidentified.

## Settings

| Setting | Default |
|---|---|
| How effects are applied (Automatic / Buttons only) | Automatic |
| Automate player actions | On |
| Casters answer their own prompts | On |
| Spells without a roll · Saves and spell attacks · Consumables and item cards · Weapon Strikes | On |
| Leave these alone (names, separated by commas) | empty |

## Good to know

- **A GM should be online.** The GM's client makes the changes. Without one, players can still affect
  their own characters, and the rest waits on the card as buttons.
- **It reads English.** Degrees of success, durations and conditions in the text are recognised in
  English only. With translated compendiums, expect little beyond simple effect links to work.
- **Damage, healing and persistent damage are left to the system's own buttons.**
- **Turn off other effect automation.** PF2e Automations runs alongside without errors, but every spell
  both modules know is applied twice.
- **Special ammunition counts as activated.** If you fire it without spending the action to activate it,
  undo what it did.
- **Area Fire and Auto-Fire** apply what runes, upgrades and ammunition do on a critical hit to whoever
  critically fails the save, and nothing from them otherwise.
- **A question holds up what follows it.** When an effect asks for a choice, that user's later casts and
  rolls wait for the answer. *Energy Vulnerability* is a button for that reason.
- **PF2e Toolbelt** is supported: saves rolled with its Target Helper are applied as well.
- **Dice So Nice** is supported: results wait for the dice to land.

## For developers

```js
// What would this spell or item apply?
const { api } = game.modules.get('scorpious187s-pf2e-sf2e-automations');
await api.planFor(await fromUuid('...'), 3); // item, cast rank
```

`npm test` runs the parser tests. `npm run coverage -- <dump folder> --list uncertain` shows how a
whole compendium is read. Spells and items whose text cannot be read correctly get a small
correction in `scripts/overrides.js`.

## Installation

Paste this manifest URL into *Install Module*:

```
https://github.com/nscarpinatodev/scorpious187s-pf2e-sf2e-automations/releases/latest/download/module.json
```

Requires [Scorpious187's Module Library](https://github.com/nscarpinatodev/scorpious187s-lib), which
tells GMs when an update is out. Foundry offers to install it along with this module.

## Licence

MIT for the code. See [NOTICES.md](NOTICES.md) for Paizo and ORC notices.
