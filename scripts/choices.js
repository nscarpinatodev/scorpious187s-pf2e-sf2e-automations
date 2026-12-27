/**
 * Effects such as Resist Energy ask a question when they are created. That question would appear for
 * whoever creates the effect, usually the GM, so it is passed to the player who cast the spell first.
 */
import { MODULE_ID } from './constants.js';
import { setting } from './settings.js';

export const CHOOSE_QUERY = `${MODULE_ID}.choose`;
const TIMEOUT = 60_000;

/**
 * @returns {Promise<*>} The chosen value, or undefined to let the system ask in the usual way.
 */
export async function askCaster({ author, unidentified }, rule, effect) {
  if (!setting('casterChooses') || !author?.active || author.isSelf) return undefined;
  // Conditional entries depend on the target's sheet; the system's own prompt evaluates those.
  if (rule.predicate?.length || rule.choices.some((c) => c.predicate || /[{@]/.test(`${c.label ?? ''}`))) return undefined;
  const choices = rule.choices.map((c) => ({ label: c.label ?? String(c.value), img: c.img ?? null }));
  try {
    const index = await author.query(CHOOSE_QUERY, { title: unidentified ? game.i18n.localize('S187AUTO.Card.Unidentified') : effect.name, prompt: rule.prompt ?? null, choices }, { timeout: TIMEOUT });
    return Number.isInteger(index) && index in rule.choices ? foundry.utils.deepClone(rule.choices[index].value) : undefined;
  } catch (error) {
    console.warn(`${MODULE_ID} | ${author.name} did not answer; asking here instead.`, error);
    return undefined;
  }
}

/** Runs on the caster's client. Only a GM may ask. */
export async function onChooseQuery({ title, prompt, choices }, { user, timeout }) {
  if (!user?.isGM || !Array.isArray(choices)) return null;
  const { DialogV2 } = foundry.applications.api;
  const escape = foundry.utils.escapeHTML;
  const options = choices.map((c, i) => `<option value="${i}">${escape(game.i18n.localize(String(c.label)))}</option>`).join('');
  let open = null;
  const answer = DialogV2.prompt({
    window: { title },
    classes: ['s187auto-dialog'],
    content: `<p>${escape(game.i18n.localize(prompt ?? 'PF2E.UI.RuleElements.ChoiceSet.Prompt'))}</p>
      <div class="form-group"><select name="choice" autofocus>${options}</select></div>`,
    ok: { callback: (_event, button) => Number(button.form.elements.choice.value) },
    render: (_event, dialog) => { open = dialog; },
    rejectClose: false,
  });
  // The GM stops waiting after the timeout, so take the question away rather than ignore the answer.
  const timer = setTimeout(() => open?.close(), timeout ?? TIMEOUT);
  return answer.finally(() => clearTimeout(timer));
}
