import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { makeTr } from "@/i18n/tpl";
import type { ThreadMeta } from "@/lib/chatStore";

let lang: "pl" | "en" = "pl";
vi.mock("@/dc/useTr", () => ({ useTr: () => makeTr(lang) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

import { ToolsOffBar } from "./ToolsOffBar";

const show = (meta: Partial<ThreadMeta>, mcpEnabled: boolean) => renderToStaticMarkup(<ToolsOffBar meta={meta as ThreadMeta} layout={{ mcpEnabled }} />);

test("a Manager says that the tool server is off and where to switch it on (M-35)", () => {
  expect(show({ managerMode: true }, false)).toMatch(/Serwer MCP „desk” jest wyłączony.*Ustawienia → Orkiestracja.*<button/s);
  lang = "en";
  expect(show({ managerMode: true }, false)).toMatch(/is off.*Settings → Orchestration/s);
  expect(show({ managerMode: true }, true)).toBe("");
  expect(show({}, false)).toBe("");
});
