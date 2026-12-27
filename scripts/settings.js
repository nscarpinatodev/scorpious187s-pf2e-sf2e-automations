import { MODULE_ID } from './constants.js';
import { slugify } from './parser.js';

const world = (key, data) => game.settings.register(MODULE_ID, key, {
  name: `S187AUTO.Settings.${key}.Name`,
  hint: `S187AUTO.Settings.${key}.Hint`,
  scope: 'world',
  config: true,
  ...data,
});

export function registerSettings() {
  world('mode', {
    type: String,
    default: 'auto',
    choices: { auto: 'S187AUTO.Settings.mode.Auto', buttons: 'S187AUTO.Settings.mode.Buttons' },
  });
  world('players', { type: Boolean, default: true });
  world('casterChooses', { type: Boolean, default: true });
  world('spells', { type: Boolean, default: true });
  world('rolls', { type: Boolean, default: true });
  world('items', { type: Boolean, default: true });
  world('strikes', { type: Boolean, default: true });
  world('ignored', { type: String, default: '' });
}

export const setting = (key) => game.settings.get(MODULE_ID, key);

/** Is this spell or item on the GM's "leave alone" list? Names and slugs both work. */
export function isIgnored(item) {
  const list = setting('ignored').split(/[,;\n]/).map(slugify).filter(Boolean);
  return list.includes(slugify(item.name)) || list.includes(item.system?.slug || '');
}
