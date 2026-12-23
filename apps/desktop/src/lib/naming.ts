/**
 * The person is typing a new name of a session or a project. The first click of the double click that opened the
 * field also switched to that session, whose chat or terminal must not take the focus when it is ready.
 */
export const isNaming = (): boolean => !!document.activeElement?.closest(".se-rename");
