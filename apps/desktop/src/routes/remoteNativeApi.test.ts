import { expect,it,vi } from "vitest";
import { readFileSync } from "node:fs";
const invoke=vi.hoisted(()=>vi.fn(async()=>({})));
vi.mock("@tauri-apps/api/core",()=>({invoke}));
import { remoteNative,minuteInput,minuteValue,deliveryLabel,phoneNoticeHelp,type PushView } from "./remoteNativeApi";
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
it("adds an Apple key by its file and explains what Apple answered",async()=>{
 await remoteNative.addAppleKey("/x/AuthKey_ABC1234567.p8");
 expect(invoke).toHaveBeenLastCalledWith("apns_configure",{input:{p8Path:"/x/AuthKey_ABC1234567.p8",keyId:undefined}});
 const label=(code:string)=>deliveryLabel({at:1,accepted:0,failed:1,code});
 expect(label("APPLE_KEY")).toContain("Dodaj klucz Apple");
 expect(label("NO_PHONE")).toContain("Żaden telefon");
 expect(label("APPLE_503")).toContain("(APPLE_503)");
});
it("says whether an Android phone showed the test, and why not",()=>{
 expect(deliveryLabel({at:1,accepted:1,confirmed:1,failed:0,code:null})).toBe("Telefon pokazał powiadomienie: 1.");
 const mixed=deliveryLabel({at:1,accepted:1,confirmed:1,failed:1,code:"PHONE_AWAY"});
 expect(mixed).toContain("Telefon pokazał powiadomienie: 1.");expect(mixed).toContain("nie ma teraz połączenia");
 expect(deliveryLabel({at:1,accepted:2,confirmed:1,failed:0,code:null})).toContain("nie jest potwierdzenie odbioru");
 const push=(direct:Record<string,boolean>)=>({apple:["i"],direct}) as unknown as PushView;
 const phone={nodeId:"a",name:"Android"};
 expect(phoneNoticeHelp(phone,push({a:true}))).toBeNull();
 expect(phoneNoticeHelp(phone,push({a:false}))).toContain("wyłączone w telefonie");
 expect(phoneNoticeHelp(phone,push({}))).toContain("Zaktualizuj");
 expect(phoneNoticeHelp({nodeId:"i",name:"iPhone"},push({}))).toBeNull();
});
it("every text about Apple has a translation",()=>{
 const en=readFileSync(new URL("../i18n/screens.en.ts",import.meta.url),"utf8");
 const source=readFileSync(new URL("./remoteApple.tsx",import.meta.url),"utf8")+readFileSync(new URL("./remoteNativeApi.ts",import.meta.url),"utf8").split("DELIVERY_HELP")[1];
 const texts=[...source.matchAll(/"([^"\n]*[ąćęłńóśźż][^"\n]*)"/gi)].map((m)=>m[1]);
 expect(texts.length).toBeGreaterThan(8);
 expect(texts.filter((t)=>!en.includes(`"${t}":`))).toEqual([]);
});
it("allows each new real command only from the main capability",()=>{
 const data=JSON.parse(readFileSync(new URL("../../src-tauri/capabilities/default.json",import.meta.url),"utf8"));
 for(const name of ["push-settings","set-push-settings","set-push-device","set-push-channel","test-push","tailscale-status","add-host","remove-host","test-host","ssh-command"]) {
  expect(data.permissions).toContain("allow-remote-"+name);
 }
 for(const name of ["status","configure","remove"]) expect(data.permissions).toContain("allow-apns-"+name);
 expect(data.webviews).toEqual(["main"]);
});
