// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextReport } from "@desk2/protocol";
import { setPrefs } from "@/state/prefs";
import { ContextPanel } from "./ContextPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const split = (messages: number, live = true): ContextReport => ({
  used: messages + 10_000, limit: 200_000, live,
  parts: [
    { id: "messages", name: "Messages", tokens: messages, kind: "used" },
    { id: "system_tools", name: "System tools", tokens: 10_000, kind: "used" },
    { id: "mcp_tools_deferred", name: "MCP tools", tokens: 48_500, kind: "deferred" },
  ],
});
const usage = { inputTokens: 1_200, outputTokens: 340, contextUsed: 20_000, contextLimit: 200_000 };

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
beforeEach(() => {
  setPrefs({ lang: "pl" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  client = new QueryClient();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
});

type Props = ComponentProps<typeof ContextPanel>;
const onCondense = vi.fn();
const draw = (patch: Partial<Props> = {}, chat: Partial<Props["chat"]> = {}) => act(async () => {
  root.render(
    <QueryClientProvider client={client}>
      <ContextPanel id="c" isolated={false} whyNot="" room={400} onCondense={onCondense} {...patch} chat={{ usage: null, busy: false, sessionId: "s1", ...chat }} />
    </QueryClientProvider>,
  );
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const text = () => host.textContent ?? "";
/** The query tells about its answer on a timer, which can be late on a busy computer. */
const shows = (part: string) => vi.waitFor(async () => { await settle(); expect(text()).toContain(part); });
const button = () => host.querySelector("button");

describe("the context panel", () => {
  it("shows what fills the context, and again after every answer", async () => {
    let tell!: (report: ContextReport) => void;
    const load = vi.fn(() => new Promise<ContextReport>((resolve) => (tell = resolve)));
    await draw({ load });
    expect(text()).toContain("Liczę, co zajmuje kontekst…");
    tell(split(16_200));
    await shows("26,2 tys. / 200 tys. (13%)");
    expect(text()).toContain("Rozmowa16,2 tys.8,1%");
    expect(text()).toContain("Ładowane na żądanie, poza licznikiemNarzędzia MCP48,5 tys.");
    expect(text()).not.toContain("Liczę");

    await draw({ load }, { busy: true });
    expect(load).toHaveBeenCalledTimes(1);
    await draw({ load }, { usage });
    expect(load).toHaveBeenCalledTimes(2);
    // The old numbers stay until the new ones come.
    expect(text()).toContain("16,2 tys.");
    tell(split(18_000));
    await shows("Rozmowa18,0 tys.9,0%");
    expect(text()).toContain("Wejście i wyjście1,2 tys. / 340");
  });

  it("says that MCP servers are not counted before the conversation runs", async () => {
    const load = async () => split(5_000, false);
    await draw({ load });
    await shows("Serwery MCP doliczą się z następną wiadomością.");
    await draw({ load, isolated: true });
    expect(text()).not.toContain("Serwery MCP");
  });

  it("falls back to the numbers of the last answer", async () => {
    const load = async () => { throw new Error("no CLI"); };
    await draw({ load }, { usage });
    await shows("Nie udało się odczytać podziału. To liczby z ostatniej odpowiedzi.");
    expect(text()).toContain("20 tys. / 200 tys. (10%)");
    await draw({ load, id: "other" });
    await shows("Nie udało się odczytać, co zajmuje kontekst.");
  });

  it("does not ask an agent that cannot tell", async () => {
    await draw();
    expect(text()).toContain("Agent poda zużycie po pierwszej odpowiedzi.");
    await draw({}, { usage: { ...usage, costUsd: "0.42" } });
    expect(text()).toContain("Ten agent podaje tylko, ile kontekstu zajął, bez podziału.");
    expect(text()).toContain("Koszt sesji$0,42");
  });

  it("condenses a conversation that exists, and says why it cannot", async () => {
    await draw({}, { sessionId: null });
    expect(button()!.disabled).toBe(true);
    await draw();
    button()!.click();
    expect(onCondense).toHaveBeenCalledTimes(1);
    await draw({ whyNot: "Ten agent nie ma polecenia, które skraca rozmowę." });
    expect(button()).toBeNull();
    expect(text()).toContain("Ten agent nie ma polecenia, które skraca rozmowę.");
  });
});
