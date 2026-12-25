import {describe,expect,it,vi} from "vitest";
import {Component} from "./glos.logic";
import {defaultCallRules} from "@/lib/agentCalls";

describe("native Agent dzwoni settings",()=>{
  function make() {
    const save=vi.fn(),call=vi.fn();
    const c=new Component({
      callStatus:{rules:{...defaultCallRules(),quiet:false},agents:["custom-agent"],sessions:[{slug:"s",agent:"custom-agent",path:"/projects/example"}],history:[],phoneReady:false},
      saveCallRules:save,call,tr:(s:string)=>s,
    });
    return {c,save,call,vals:()=>c.renderVals() as Record<string,any>};
  }
  it("writes every rule and per-agent choice rather than a local-only switch",()=>{
    const a=make();const v=a.vals();
    v.conditions.forEach((c:any)=>c.toggle());v.agents[0].toggle();v.devices[2].pick();v.toggleQuiet();
    v.editMinutes({target:{value:"7"}});v.editQuietStart({target:{value:"21:30"}});v.editQuietEnd({target:{value:"08:15"}});
    expect(a.save.mock.calls.map(c=>c[0])).toEqual([{approval:true},{tests:true},{deploy:true},{limit:true},{agents:["custom-agent"]},{destination:"both"},{quiet:true},{approvalMinutes:7},{quietStart:1290},{quietEnd:495}]);
    expect(v.agents.map((a:any)=>a.id)).toEqual(["custom-agent"]);
    expect(v.noCallHistory).toBe(true);
  });
  it("says what still keeps the phone silent",()=>{
    const a=make();
    const hints=(rules:object,phoneReady:boolean)=>{
      a.c.props={...a.c.props,callStatus:{...a.c.props.callStatus,rules:{...defaultCallRules(),...rules},phoneReady}};
      const v=a.vals();return [v.phoneBlocked,v.noAutoCalls];
    };
    expect(hints({destination:"phone"},false)).toEqual([true,true]);
    expect(hints({destination:"mac",approval:true,agents:["claude"]},false)).toEqual([false,false]);
    expect(hints({destination:"both",approval:true},true)).toEqual([false,true]);
    expect(hints({destination:"both",agents:["claude"]},true)).toEqual([false,true]);
    expect(hints({destination:"both",approval:true,agents:["claude"]},true)).toEqual([false,false]);
  });
  it("test call targets the selected actual session",()=>{
    const a=make();a.vals().callNow();expect(a.call).toHaveBeenCalledWith("s");
  });
  it("distinguishes undelivered phone calls from missed calls in history",()=>{
    const c=new Component({
      callStatus:{
        rules:{...defaultCallRules(),destination:"phone"},agents:["claude"],sessions:[],phoneReady:true,
        history:[
          {id:"1",session:{slug:"s1",agent:"claude",path:"/p/app"},reason:"limit",at:100,destination:"phone",status:"undelivered",laterAt:null},
          {id:"2",session:{slug:"s1",agent:"claude",path:"/p/app"},reason:"limit",at:200,destination:"phone",status:"missed",laterAt:null},
        ],
      },
      saveCallRules:vi.fn(),call:vi.fn(),tr:(s:string)=>s,
    });
    const h=(c.renderVals() as Record<string,any>).callHistory;
    expect(h.map((x:any)=>x.status)).toEqual(["Telefon nie dostał","Nieodebrane"]);
  });
});
