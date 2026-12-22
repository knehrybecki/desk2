import { describe, expect, it } from "vitest";
import { hiddenProjectEntries, unhideProject } from "./hiddenProjects";

describe("projects removed from the list", () => {
  it("are named by their folder", () => {
    expect(hiddenProjectEntries({ hiddenProjects: ["/p/mmcad", "C:\\p\\crm"] }).map((p) => p.name)).toEqual(["mmcad", "crm"]);
    expect(hiddenProjectEntries({})).toEqual([]);
    expect(hiddenProjectEntries(null)).toEqual([]);
  });

  it("come back when the project or a folder inside it is opened", () => {
    const layout = { hiddenProjects: ["/p/mmcad", "/p/crm"] };
    expect(unhideProject(layout, "/p/mmcad")).toEqual({ hiddenProjects: ["/p/crm"] });
    expect(unhideProject(layout, "/p/mmcad/apps/web")).toEqual({ hiddenProjects: ["/p/crm"] });
  });

  it("stay removed when another project is opened", () => {
    expect(unhideProject({ hiddenProjects: ["/p/mmcad"] }, "/p/mmcad-2")).toBeNull();
    expect(unhideProject({}, "/p/mmcad")).toBeNull();
  });
});
