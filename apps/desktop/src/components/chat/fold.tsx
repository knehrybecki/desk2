import { splitSlugs } from "@/lib/sessionLinks";
export { Fold, Toggle, useOpen } from "@desk2/ui";

/** The name of a row for the button that opens it, when the row holds a link to a session; else undefined. */
export const linkedName = (text: string) => (splitSlugs(text).some((part) => part.slug) ? text : undefined);
