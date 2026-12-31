// Short ways to write a step. A step is only data, see `Step` in packages/front-shots/src/project.mjs.
export const click = (target, more) => ({ act: "click", target, ...more });
export const hover = (target) => ({ act: "hover", target });
export const type = (target, value) => ({ act: "type", target, value });
/** Writes where the text cursor is already. */
export const typeHere = (value) => ({ act: "type", value });
export const clear = (target) => ({ act: "clear", target });
export const key = (value, more) => ({ act: "key", value, ...more });
/** Lets the clock of the page run, e.g. until a scripted answer is over. */
export const pass = (ms) => ({ act: "wait", value: ms });
/** Conversations made for a scene. */
export const create = (list) => ({ act: "call", target: "create", value: [list] });
/** What an agent says in a conversation of the preview: events from data.mjs. */
export const say = (chat, events) => ({ act: "call", target: "say", value: [chat, events] });
export const ring = (call) => ({ act: "call", target: "ring", value: [call], wait: 600 });
/** Shortcuts of Desk, by their names in src/lib/keys.ts. */
export const ACCOUNT = key("Meta+Shift+a");
export const RUN = key("Meta+u");
/** Draws the parts of a scene again with other props, as when an agent goes on. */
export const parts = (list) => ({ act: "call", target: "parts", value: [list], wait: 400 });
