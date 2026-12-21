import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {invoke} from "@tauri-apps/api/core";
import type {Account,AgentInfo,ChatAgent} from "@desk2/protocol";
import {Dialog} from "@/components/ui/dialog";
import {ModelPicker} from "./ModelPicker";
import {api,isTauriRuntime} from "@/lib/api";
import {chooseAuto,routedModel,agentLabel,type SelectedModel} from "@/lib/chatChoices";
import {isGenericAcp,supportsTileChat} from "@/lib/tileChat";
import {agentBadge,autoCandidates,installAction,launchableAgents,viewFor} from "@/lib/agentCatalog";
import "./rich-chat.css";

export interface LaunchChoice{agent:string;account:string;model?:SelectedModel;view:"chat"|"term";auto:boolean}
export function orderedAgents(agents:AgentInfo[],last:string){return launchableAgents(agents).sort((a,b)=>Number(b.id===last)-Number(a.id===last));}
const AgentBadge=({a}:{a:AgentInfo})=>{const b=agentBadge(a.id,a.name);return <span aria-hidden="true" style={{display:"inline-grid",placeItems:"center",width:18,height:18,borderRadius:5,marginRight:8,fontSize:11,fontWeight:600,color:"#fff",background:`hsl(${b.hue} 45% 42%)`}}>{b.letter}</span>;};
export function ChatLauncher({path,initial,agents,accounts,onLaunch,onClose,onSettings,onTerminal,onWorkflow}:{path:string;initial:string;agents:AgentInfo[];accounts:Account[];onLaunch:(choice:LaunchChoice)=>Promise<void>;onClose:()=>void;onSettings:()=>void;onTerminal:()=>void;onWorkflow:()=>void}){
 const[last]=useState(()=>{try{return localStorage.getItem("desk-last-agent")??initial;}catch{return initial;}});
 const[agent,setAgent]=useState(initial),[search,setSearch]=useState(""),[account,setAccount]=useState(""),[view,setView]=useState<"chat"|"term">("chat"),[model,setModel]=useState<SelectedModel|undefined>(),[picker,setPicker]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const limits=useQuery({queryKey:["usage"],queryFn:()=>api.usage([...agents.filter(a=>supportsTileChat(a.id)).map(a=>a.id),"agy"]),staleTime:30_000});
 const current=agents.find(a=>a.id===agent);
 const exhausted=(id:string)=>limits.data?.some(u=>u.agent===(id==="gemini"&&agents.find(a=>a.id===id)?.command==="agy"?"agy":id)&&u.windows.some(w=>w.usedPercent>=99.5));
 const launch=async()=>{
  setBusy(true);setError("");
  try{
   let choice:LaunchChoice={agent,account,model,view,auto:agent==="auto"};
   if(agent==="auto"){
    const d=await chooseAuto(invoke,"",autoCandidates(agents));const id=d.agent==="agy"?"gemini":d.agent;
    const model=routedModel(d);
    if(view==="term"&&model.program&&agents.find(a=>a.id===id)?.command!==model.program)throw new Error("Wybrany runtime Auto nie odpowiada temu terminalowi. Otwórz Chat albo wybierz agenta ręcznie.");
    choice={agent:id,account:d.agent==="agy"?"gemini-default":d.accountId,view:viewFor({id},view),auto:false,model};
   }
   await onLaunch(choice);try{localStorage.setItem("desk-last-agent",choice.agent);}catch{}onClose();
  }catch(e){setError(String(e));}finally{setBusy(false);}
 };
 const maintenance=async()=>{
  setError("");try{
   if(!isTauriRuntime())throw new Error("Instalacja CLI jest dostępna tylko w aplikacji.");
   const command=await invoke<string>("agent_cli_command",{agent});
   if(!window.confirm("Uruchomić oficjalny instalator CLI w nowym terminalu?\n\n"+command))return;
   const slug=await api.openSession(path,"shell",Math.floor(Date.now()/1000),undefined,undefined,false,undefined,"term");
   await api.typeIntoSession(slug,command);
  }catch(e){setError(String(e));}
 };
 return <Dialog label="Nowa karta" onClose={()=>{if(!busy)onClose();}} style={{width:480,maxWidth:"calc(100vw - 32px)"}}>
 <header><h2>Nowa karta</h2><button aria-label="Zamknij" disabled={busy} onClick={onClose}>×</button></header>
 <input autoFocus aria-label="Szukaj agenta" placeholder="Szukaj agenta" value={search} onChange={e=>setSearch(e.target.value)}/>
 <div className="reply-actions"><button onClick={onTerminal}>Terminal</button><button onClick={onWorkflow}>Workflow</button><button onClick={onSettings}>Ustawienia agentów</button></div>
 <div role="listbox" aria-label="Agenci" className="launcher-agents">
 {!search||"auto".includes(search.toLowerCase())?<button className="choice" role="option" aria-selected={agent==="auto"} onClick={()=>{setAgent("auto");setModel(undefined);setAccount("");}}>Auto <small>Reguły i dostępne limity</small></button>:null}
 {orderedAgents(agents,last).filter(a=>(a.id+" "+agentLabel(a.id,a.installed?a.command:undefined,a.name)).toLowerCase().includes(search.toLowerCase())).map(a=><button className="choice" role="option" key={a.id} aria-selected={agent===a.id} disabled={exhausted(a.id)} onClick={()=>{setAgent(a.id);setAccount("");setModel(undefined);if(!supportsTileChat(a.id)||a.id==="opencode")setView("term");}}><span><AgentBadge a={a}/>{agentLabel(a.id,a.installed?a.command:undefined,a.name)}{a.id===last?" · ostatnio używany":""}</span><small>{exhausted(a.id)?"Limit wykorzystany":a.installed?(a.acp?"CLI dostępne · ACP":"CLI dostępne"):"Nie zainstalowano"}</small></button>)}</div>
 <label>Konto<select value={account} onChange={e=>{setAccount(e.target.value);setModel(undefined);}} disabled={agent==="auto"||current?.command==="agy"}><option value="">{current?.command==="agy"?"Konto zalogowane w Antigravity":"Domyślne konto"}</option>{accounts.filter(a=>a.agent===agent).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
 <div className="seg"><button aria-pressed={view==="chat"} disabled={agent!=="auto"&&(!supportsTileChat(agent)||agent==="opencode")} onClick={()=>setView("chat")}>Chat</button><button aria-pressed={view==="term"} onClick={()=>{setView("term");}}>CLI</button></div>
 {supportsTileChat(agent)&&agent!=="opencode"&&!isGenericAcp(agent)&&<button disabled={!current?.installed} className="choice" onClick={()=>setPicker(true)}>Model: {model?.name??"domyślny CLI"}{model?.effort?" · "+model.effort:""}</button>}
 {agent==="gemini"&&<p className="muted">Antigravity udostępnia pełną pulę modeli swojego konta. Gemini CLI jest używane tylko wtedy, gdy Antigravity nie jest zainstalowane.</p>}
 {current?.builtin&&(current.installed||current.installable)&&<button disabled={busy} onClick={()=>void maintenance()}>{current.installed?"Zaktualizuj CLI":"Zainstaluj"}</button>}
 {current&&!current.installed&&installAction(current).kind!=="none"&&<p className="muted">Jak zainstalować: <code>{installAction(current).text}</code></p>}
 {picker&&supportsTileChat(agent)&&!isGenericAcp(agent)&&<ModelPicker cwd={path} account={account} agent={agent} selected={model} allowAuto={false} onPick={m=>{if(m)setModel(m);}} onClose={()=>setPicker(false)}/>}
 {error&&<p role="alert">{error}</p>}
 <footer><button disabled={busy} onClick={onClose}>Anuluj</button><button className="btn-primary" disabled={busy||(!current?.installed&&agent!=="auto")||exhausted(agent)} onClick={()=>void launch()}>{busy?"Otwieranie…":"Otwórz"}</button></footer>
 </Dialog>;
}
