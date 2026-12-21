import { expect,it,vi } from "vitest";
import { readFileSync } from "node:fs";
const invoke=vi.hoisted(()=>vi.fn(async()=>({})));
vi.mock("@tauri-apps/api/core",()=>({invoke}));
import { remoteNative,minuteInput,minuteValue,deliveryLabel } from "./remoteNativeApi";
it("preserves explicit device identity, secret-preserving preference patch and host command",async()=>{
 await remoteNative.device("phone",true);
 expect(invoke).toHaveBeenLastCalledWith("remote_set_push_device",{nodeId:"phone",enabled:true});
 await remoteNative.savePush({server:"https://notify.example.test",token:null,preferences:{events:[],quiet:true,quietStart:1320,quietEnd:420}});
 expect(invoke).toHaveBeenLastCalledWith("remote_set_push_settings",{settings:expect.objectContaining({token:null})});
 await remoteNative.sshCommand("render");expect(invoke).toHaveBeenLastCalledWith("remote_ssh_command",{alias:"render"});
});
it("validates quiet boundaries and never promises phone delivery",()=>{
 expect(minuteValue("00:00")).toBe(0);expect(minuteValue("23:59")).toBe(1439);
 expect(minuteInput(420)).toBe("07:00");
 expect(()=>minuteValue("24:00")).toThrow();expect(()=>minuteValue("")).toThrow();
 expect(deliveryLabel({at:1,accepted:1,failed:0,code:null})).toContain("nie jest potwierdzenie odbioru");
});
it("allows each new real command only from the main capability",()=>{
 const data=JSON.parse(readFileSync(new URL("../../src-tauri/capabilities/default.json",import.meta.url),"utf8"));
 for(const name of ["push-settings","set-push-settings","set-push-device","set-push-channel","test-push","tailscale-status","add-host","remove-host","test-host","ssh-command"]) {
  expect(data.permissions).toContain("allow-remote-"+name);
 }
 expect(data.webviews).toEqual(["main"]);
});
