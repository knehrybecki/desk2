export type Translate = (text: string) => string;
export const identity: Translate = (text) => text;
