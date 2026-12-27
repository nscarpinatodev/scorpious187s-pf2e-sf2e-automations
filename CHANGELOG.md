# Changelog

## 0.1.1

- **Now requires Scorpious187's Module Library**, which tells GMs when an update is out. Foundry offers to
  install it with this module.

No changes to how effects are applied.

## 0.1.0

Initial release, for Foundry v14 with the Pathfinder 2e (8.x) and Starfinder 2e (1.x) systems.

- Applies the effects and conditions of spells, consumables, bombs, grenades and Strikes by reading
  their descriptions. Whatever the text leaves open is offered as a button on the chat card.
- Strikes also apply what property runes, weapon upgrades and special ammunition do on a hit, with a
  button for any save they call for.
- Handles degrees of success, "As failure, but ...", rerolls, heightened durations, immunities, and
  durations that end on the target's turn.
- A spell whose save or attack results are rewritten at a higher rank gets buttons instead.
- Applies to everyone in a placed area when nothing is targeted.
- Effects from unidentified items stay unidentified for players.
- Undo for every result.
- Effects that mark a creature mark the one the caster targeted.
- Spells that reach others when heightened (*Darkvision* at 3rd rank) go to the targeted ally.
- Prompts go to the player who cast the spell.
- Works with PF2e Toolbelt's Target Helper and waits for Dice So Nice.
