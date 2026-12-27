/**
 * What else a weapon brings to a Strike: its property runes, installed upgrades and loaded ammunition.
 *
 * The roll only names the weapon. Runes are listed in the roll's options; ammunition and upgrades are
 * copied onto the message when it is made, because the round may be used up a moment later.
 */
import { MODULE_ID } from './constants.js';

/** Runes that go by another name in the compendium. */
const RENAMED = { disrupting: 'vitalizing', 'greater-disrupting': 'greater-vitalizing' };
const INSTALLED = /^(?:installed|attached|etched)/;
const RUNE_OPTION = /^(?:origin:)?item:rune:property:(.+)$/;

/** Is there anything in this text the module could act on? Keeps plain bullets out of the message. */
const worthKeeping = (item) => /@UUID\[[^\]]*(?:effects|conditions|conditionitems)\.|@Check\[/.test(item._source.system.description.value ?? '');

/** The ammunition and upgrades of a weapon, in the order that grants refer to them. */
export function carriedItems(weapon) {
  const upgrades = [...(weapon?.subitems ?? [])].filter((i) => i.type === 'equipment' && INSTALLED.test(i.system.usage?.value ?? ''));
  return [weapon?.ammo, ...upgrades].filter((item) => item && worthKeeping(item));
}

/** The property runes of the weapon as it was used, including those lent to it by an effect or upgrade. */
export function runeSlugs(options, weapon) {
  const own = (weapon?.system?.runes?.property ?? []).map((key) => key.replace(/([A-Z])/g, '-$1').toLowerCase());
  return [...new Set([...(options ?? []).map((o) => RUNE_OPTION.exec(o)?.[1]).filter(Boolean), ...own])];
}

/** "greater-thundering" is "thundering-greater" in the compendium. */
export const compendiumSlug = (slug) => (RENAMED[slug] ?? slug).replace(/^(greater|major|true)-(.+)$/, '$2-$1');

const cache = new Map();

/** The compendium item for a rune, or, where a system has none, a stand-in made from the rune's own notes. */
export function findRune(slug) {
  if (!cache.has(slug)) cache.set(slug, loadRune(slug));
  return cache.get(slug);
}

async function loadRune(slug) {
  const wanted = compendiumSlug(slug);
  const packs = game.packs.filter((p) => p.documentName === 'Item' && /equipment(?:-srd)?$/.test(p.metadata.name));
  packs.sort((a, b) => (b.metadata.packageName === game.system.id) - (a.metadata.packageName === game.system.id));
  for (const pack of packs) {
    const index = await pack.getIndex({ fields: ['system.slug', 'system.usage'] });
    const named = index.filter((e) => e.type === 'equipment' && e.system?.slug === wanted);
    const entry = named.find((e) => INSTALLED.test(e.system.usage?.value ?? '')) ?? named[0]; // Bloodbane is filed as held.
    if (entry) return pack.getDocument(entry._id);
  }
  const path = `PF2E.WeaponPropertyRune.${slug.replace(/-(\w)/g, (_m, letter) => letter.toUpperCase())}`;
  const notes = ['success', 'criticalSuccess'].map((o) => `${path}.Note.${o}`).filter((key) => game.i18n.has(key)).map((key) => `<p>${game.i18n.localize(key)}</p>`);
  if (!notes.length) return null;
  return {
    name: game.i18n.localize(`${path}.Name`),
    type: 'equipment',
    uuid: `${MODULE_ID}.rune.${slug}`,
    system: { slug: wanted, level: { value: 1 }, traits: { value: [] }, description: { value: notes.join('') } },
  };
}
