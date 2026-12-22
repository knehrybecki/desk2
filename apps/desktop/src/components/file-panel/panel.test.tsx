import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { CodePreview } from "./CodePreview";
import { loadSettings, saveSettings, PANEL_KEY } from "./model";

describe("file panel UI and persistence", () => {
  it("renders highlighted code and diff without executing HTML", () => {
    const html = renderToStaticMarkup(createElement(CodePreview, { text: 'const x = "<img onerror=bad()>";' }));
    expect(html).toContain("fp-token-keyword");
    expect(html).toContain("&lt;img onerror=bad()&gt;");
    expect(html).not.toContain("<img");
    const diff = renderToStaticMarkup(createElement(CodePreview, { text: "+new\n-old", diff: true }));
    expect(diff).toContain("fp-add");
    expect(diff).toContain("fp-del");
  });
  it("isolates width/open/selection per session and tolerates corrupted storage", () => {
    const data = new Map<string,string>();
    const storage = { getItem: (k:string) => data.get(k) ?? null, setItem: (k:string,v:string) => { data.set(k,v); } };
    saveSettings(storage,"one",{open:true,width:555,selected:"src/main.ts"});
    saveSettings(storage,"two",{open:false,width:300,selected:"README.md"});
    expect(loadSettings(storage,"one")).toEqual({open:true,width:555,selected:"src/main.ts"});
    expect(loadSettings(storage,"two").open).toBe(false);
    data.set(PANEL_KEY,"broken");
    expect(loadSettings(storage,"one").width).toBe(420);
    expect(() => saveSettings({getItem:()=>null,setItem:()=>{throw Error("disabled");}},"one",{open:true,width:420,selected:""})).not.toThrow();
  });
  it("is mounted next to sessions and standalone chats, with no writes to project files", () => {
    for(const file of ["sessions.tsx","rozmowa.tsx"]) expect(readFileSync(new URL("../../routes/"+file,import.meta.url),"utf8")).toContain("<FilePanelLayout");
    const src = readFileSync(new URL("./FilePanel.tsx",import.meta.url),"utf8");
    // Polls the project only while the file list is on screen.
    expect(src).toMatch(/refetchInterval: open && drawerMode === "files" \? \d+ : false/);
    expect(src).toContain('window.removeEventListener("keydown"');
    expect(src).toContain('desk.locked');
    const api = readFileSync(new URL("./backend.ts",import.meta.url),"utf8");
    expect(api).not.toContain("write_text");
    expect(api).not.toContain("project_files");
  });
  it("keeps the file panel to the right despite the screen column wrapper", () => {
    const css = readFileSync(new URL("./panel.css", import.meta.url), "utf8");
    expect(css).toContain(".main .file-panel-layout{");
    expect(css.split("}")[0]).toContain("flex-direction:row");
  });
  it("permits panel commands only in the main capability, never in the preview", () => {
    const cap = JSON.parse(readFileSync(new URL("../../../src-tauri/capabilities/default.json",import.meta.url),"utf8"));
    expect(cap.webviews).toEqual(["main"]);
    for(const command of ["snapshot","read","diff","preview","external","close","bounds"]) expect(cap.permissions).toContain("allow-file-panel-"+command);
  });
});
