import type { Bootstrap } from "@desk2/protocol";

/** Where new projects go: the folder saved in the layout, else the one Rust found on this computer. */
export const projectsFolder = (b: { layout: Pick<Bootstrap["layout"], "projectsDir">; projectsDir: string } | undefined): string =>
  b?.layout.projectsDir || b?.projectsDir || "";
