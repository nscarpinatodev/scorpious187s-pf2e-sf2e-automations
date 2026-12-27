/** Draws the results of a cast, roll or used item underneath its chat card. */
import { MODULE_ID, SELF_ENDING_CONDITIONS } from './constants.js';
import { onCardAction, onSaveAction } from './chat.js';
import { localize } from './effects.js';
import { setting } from './settings.js';

const ICONS = {
  applied: 'fa-check', immune: 'fa-shield-halved', kept: 'fa-equals', stronger: 'fa-angles-up',
  cancelled: 'fa-ban', missing: 'fa-triangle-exclamation', invalid: 'fa-ban', undone: 'fa-rotate-left',
};

/** With player automation off, the buttons are the GM's alone. */
const mayPress = () => game.user.isGM || setting('players');

function durationText({ kind, slug, duration }) {
  // Conditions that neither wear off nor have a stated end stay until someone removes them.
  if (!duration) return kind === 'condition' && !SELF_ENDING_CONDITIONS.has(slug) && slug !== 'stunned' ? localize('Duration.unlimited') : '';
  if (duration.anchor) return localize(`Duration.${duration.anchor}.${duration.now ? 'now' : duration.edge}`);
  if (duration.unit === 'unlimited') return localize('Duration.unlimited');
  const amount = duration.formula ?? duration.value;
  return localize(amount === 1 ? `Duration.one.${duration.unit}` : `Duration.many.${duration.unit}`, { amount });
}

/** Players see creature names only where the token itself would show them. */
function creatureName(result) {
  const token = result.token ? fromUuidSync(result.token) : null;
  const hidden = !game.user.isGM && token && !token.isOwner && token.playersCanSeeName === false;
  return hidden ? localize('Card.HiddenCreature') : token?.name ?? result.name ?? '';
}

function icon(name) {
  const element = document.createElement('i');
  element.className = `fa-solid ${name}`;
  element.inert = true;
  return element;
}

function control(action, key, tooltip, children) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `s187auto-${action}`;
  button.dataset.s187auto = action;
  button.dataset.key = key;
  button.dataset.tooltip = tooltip;
  button.ariaLabel = tooltip;
  button.append(...children);
  return button;
}

function drawResult(key, result) {
  const chip = document.createElement('span');
  chip.className = `s187auto-chip ${result.status}`;
  const name = creatureName(result);
  const actor = result.actor ? fromUuidSync(result.actor) : null;
  if (result.status === 'offer') {
    const reason = result.reason ? localize(`Reason.${result.reason}`) : localize('Card.ApplyHint');
    const hint = result.actor ? reason : `${reason} ${localize('Card.ShiftHint')}`;
    chip.append(control('apply', key, hint, [icon('fa-wand-magic-sparkles'), result.actor ? localize('Card.ApplyTo', { name }) : localize('Card.Apply')]));
    return chip;
  }
  chip.dataset.tooltip = localize(`Status.${result.status}`);
  chip.append(icon(ICONS[result.status] ?? 'fa-question'), name);
  if (result.status === 'applied' && mayPress() && (game.user.isGM || actor?.isOwner)) {
    chip.append(control('undo', key, localize('Card.Undo'), [icon('fa-xmark')]));
  }
  if (result.status === 'undone' && mayPress() && (game.user.isGM || actor?.isOwner)) {
    chip.append(control('apply', key, localize('Card.ApplyTo', { name }), [icon('fa-rotate-right')]));
  }
  return chip;
}

/** A save that a hit calls for. Whoever runs the creature gets the button; only the GM sees the DC. */
function drawSave(index, pending) {
  const actor = pending.token ? fromUuidSync(pending.token)?.actor : fromUuidSync(pending.actor ?? '');
  if (!actor?.isOwner) return null;
  const secret = pending.unidentified && !game.user.isGM;
  const row = document.createElement('div');
  row.className = 's187auto-row';
  if (pending.img && !secret) {
    const img = document.createElement('img');
    img.src = pending.img;
    img.alt = '';
    row.append(img);
  }
  const title = document.createElement('span');
  title.className = 's187auto-name';
  title.textContent = secret ? localize('Card.Unidentified') : pending.via;
  const save = game.i18n.localize(CONFIG.PF2E.saves[pending.save]);
  const label = game.user.isGM && pending.dc ? localize('Card.SaveDC', { save, dc: pending.dc }) : save;
  const chip = document.createElement('span');
  chip.className = 's187auto-chip offer';
  chip.append(control('save', String(index), localize('Card.SaveHint', { name: creatureName(pending) }), [icon('fa-dice-d20'), label]));
  const chips = document.createElement('span');
  chips.className = 's187auto-chips';
  chips.append(chip);
  row.append(title, chips);
  return row;
}

export function onRenderMessage(message, html) {
  const { plan = {}, results = {}, saves = [] } = message.flags?.[MODULE_ID] ?? {};
  if (!(Object.keys(plan).length || saves.length) || message.isContentVisible === false) return;
  const mayOffer = mayPress() && (game.user.isGM || message.isAuthor || message.actor?.isOwner || message.item?.actor?.isOwner);

  const section = document.createElement('section');
  section.className = 's187auto';
  for (const grant of Object.values(plan)) {
    const mine = Object.entries(results).filter(([key, r]) => key.split('-')[0] === grant.id
      && r.status !== 'superseded'
      && (r.status !== 'offer' || mayOffer)
      && (!r.hidden || game.user.isGM));
    if (!mine.length) continue;
    const row = document.createElement('div');
    row.className = 's187auto-row';
    // The name would tell players what the item they have not identified is.
    const secret = grant.unidentified && !game.user.isGM;
    if (grant.img && !secret) {
      const img = document.createElement('img');
      img.src = grant.img;
      img.alt = '';
      row.append(img);
    }
    const title = document.createElement('span');
    title.className = 's187auto-name';
    title.textContent = secret ? localize('Card.Unidentified') : grant.label;
    // For a rune or round, also say which: the card is titled after the weapon.
    const details = secret ? '' : [grant.via, durationText(grant)].filter((text, i) => text && !(i === 0 && grant.label.includes(text))).join(' · ');
    if (details) {
      const small = document.createElement('small');
      small.textContent = details;
      title.append(' ', small);
    }
    const chips = document.createElement('span');
    chips.className = 's187auto-chips';
    chips.append(...mine.map(([key, result]) => drawResult(key, result)));
    row.append(title, chips);
    section.append(row);
  }
  for (const [index, pending] of saves.entries()) {
    const row = drawSave(index, pending);
    if (row) section.append(row);
  }
  if (!section.childElementCount) return;

  section.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-s187auto]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    button.disabled = true;
    try {
      if (button.dataset.s187auto === 'save') await onSaveAction(message, Number(button.dataset.key), event);
      else await onCardAction(message, { action: button.dataset.s187auto, key: button.dataset.key, useTargets: event.shiftKey });
    } catch (error) {
      console.error(`${MODULE_ID} |`, error);
      ui.notifications.error(localize('Warn.Failed'));
    } finally {
      button.disabled = false;
    }
  });
  (html.querySelector('.message-content') ?? html).append(section);
}
