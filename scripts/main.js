import { MODULE_ID, SUPPORTED_SYSTEMS } from './constants.js';
import { onRenderMessage } from './card.js';
import {
  APPLY_QUERY, SAVE_QUERY, onApplyQuery, onCreateMessage, onDeleteMessage, onPreCreateMessage, onSaveQuery, onToolbeltSave, planFor,
} from './chat.js';
import { CHOOSE_QUERY, onChooseQuery } from './choices.js';
import { registerSettings } from './settings.js';

Hooks.once('init', () => {
  if (!SUPPORTED_SYSTEMS.includes(game.system.id)) {
    console.warn(`${MODULE_ID} | Unsupported system "${game.system.id}"; the module does nothing here.`);
    return;
  }
  registerSettings();
  CONFIG.queries[CHOOSE_QUERY] = onChooseQuery;
  CONFIG.queries[APPLY_QUERY] = onApplyQuery;
  CONFIG.queries[SAVE_QUERY] = onSaveQuery;

  // The Starfinder system is built from the Pathfinder codebase: same documents, same messages, only
  // the flag scope differs (chat.js reads it from game.system.id).
  Hooks.on('preCreateChatMessage', onPreCreateMessage);
  Hooks.on('createChatMessage', onCreateMessage);
  Hooks.on('deleteChatMessage', onDeleteMessage);
  Hooks.on('renderChatMessageHTML', onRenderMessage);
  Hooks.on('pf2e-toolbelt.rollSave', onToolbeltSave);
  Hooks.on('pf2e-toolbelt.rerollSave', onToolbeltSave);

  game.modules.get(MODULE_ID).api = {
    /** What would this spell or item apply? `await api.planFor(item, castRank)` */
    planFor,
  };
});
