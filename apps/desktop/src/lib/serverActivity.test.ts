import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeServerActivity, serverActivity } from "./serverActivity";
const mocks=vi.hoisted(()=>({invoke:vi.fn(),listen:vi.fn()}));
vi.mock("@tauri-apps/api/core",()=>({invoke:mocks.invoke}));
vi.mock("@tauri-apps/api/event",()=>({listen:mocks.listen}));
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});
describe("native server activity bridge",()=>{
  it("uses the real backend and event channel rather than inventory-based samples", async()=>{
    vi.stubGlobal("window",{__TAURI_INTERNALS__:{}});
    mocks.invoke.mockResolvedValue([]);
    mocks.listen.mockResolvedValue(()=>{});
    expect(await serverActivity.list()).toEqual([]);
    const handler=vi.fn(); await serverActivity.listen(handler);
    expect(mocks.invoke).toHaveBeenCalledWith("servers_activity");
    expect(mocks.listen).toHaveBeenCalledWith("servers://activity",expect.any(Function));
    const event={id:"e1",kind:"saved" as const,host:"fixture",tsMs:1,count:0};
    mocks.listen.mock.calls[0][1]({payload:event});
    expect(handler).toHaveBeenCalledWith(event);
  });
  it("deduplicates history and live delivery without creating extra events",()=>{
    const event={id:"e1",kind:"mapped" as const,host:"fixture",tsMs:1,count:2};
    expect(mergeServerActivity([event],[event])).toEqual([event]);
    expect(mergeServerActivity([],[])).toEqual([]);
  });
  it("browser without a backend never invokes native commands",async()=>{
    vi.stubGlobal("window",{});
    expect(await serverActivity.list()).toEqual([]);
    await serverActivity.listen(vi.fn());
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.listen).not.toHaveBeenCalled();
  });
});
