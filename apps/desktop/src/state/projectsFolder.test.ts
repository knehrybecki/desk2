import { expect, it } from "vitest";
import { projectsFolder } from "./projectsFolder";

it("uses the folder found on the computer until one is saved", () => {
  expect(projectsFolder({ layout: { projectsDir: null }, projectsDir: "/Users/a/Projects" })).toBe("/Users/a/Projects");
  expect(projectsFolder({ layout: { projectsDir: "" }, projectsDir: "/Users/a/Projects" })).toBe("/Users/a/Projects");
  expect(projectsFolder({ layout: { projectsDir: "/work" }, projectsDir: "/Users/a/Projects" })).toBe("/work");
  expect(projectsFolder(undefined)).toBe("");
});
