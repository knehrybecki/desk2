import {useEffect,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {useQuery} from "@tanstack/react-query";
import {api,isTauriRuntime} from "@/lib/api";
import {catalogRows,effortIndex,modelChoiceKey,agentLabel,type Catalog,type SelectedModel,type DiscoveredModel} from "@/lib/chatChoices";
import type {ChatAgent} from "@desk2/protocol";
import { AgentAvatar } from "../AgentAvatar";
import "./rich-chat.css";

export function ModelPicker({cwd,account="",agent,selected,onPick,onClose,allowAuto=true,known=[]}:{cwd:string;account?:string;agent?:ChatAgent;selected?:SelectedModel;onPick:(m:SelectedModel|null)=>void;onClose:()=>void;allowAuto?:boolean;known?:DiscoveredModel[]}){
 const [query,setQuery]=useState(""),[provider,setProvider]=useState(agent??"all"),[focus,setFocus]=useState(0),[choice,setChoice]=useState<DiscoveredModel|undefined>(selected),[effort,setEffort]=useState(selected?.effort??"high");
 const catalog=useQuery({queryKey:["chat-catalog",cwd,account,agent],queryFn:()=>isTauriRuntime()?invoke<Catalog>("chat_catalog",{cwd,account,agent}):Promise.resolve({models:[],errors:["Katalog modeli jest odczytywany z CLI w aplikacji."]}),staleTime:60_000,retry:false});
 const limits=useQuery({queryKey:["usage"],queryFn:()=>api.usage(["claude","codex","gemini","agy"]),staleTime:30_000});
 const models=[...(catalog.data?.models??[]),...known].filter((m,i,a)=>a.findIndex(v=>modelChoiceKey(v)===modelChoiceKey(m))===i);
 const rows=catalogRows(models,query,provider,limits.data??[],catalog.data?.programs);
 const use=(m:DiscoveredModel)=>{if(rows.find(r=>modelChoiceKey(r)===modelChoiceKey(m))?.disabled)return;const e=m.efforts.includes(effort)?effort:m.efforts.at(-1)??null;onPick({...m,effort:e});onClose();};
 useEffect(()=>setFocus(0),[query,provider]);
 const key=(e:React.KeyboardEvent)=>{
  if(e.key==="Escape"){e.preventDefault();onClose();}
  if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();setFocus(n=>Math.max(0,Math.min(rows.length-1,n+(e.key==="ArrowDown"?1:-1))));}
  if((e.metaKey||e.ctrlKey)&&/^[1-9]$/.test(e.key)){e.preventDefault();const m=rows[Number(e.key)-1];if(m&&!m.disabled)use(m);}
  if(e.key==="Enter"&&rows[focus]&&!rows[focus].disabled){e.preventDefault();use(rows[focus]);}
 };
 const active=choice??rows[focus];
 return <div className="model-browser" onKeyDown={key} role="dialog" aria-label="Wybierz model">
 <input autoFocus type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Szukaj modelu" aria-label="Szukaj modelu"/>
 {allowAuto&&<button className="choice" onClick={()=>{onPick(null);onClose();}}>Auto <small>według reguł i dostępnych limitów</small></button>}
 <div className="model-browser-grid"><nav aria-label="Dostawcy">{(agent?[agent]:["all","claude","codex","gemini","opencode"]).map(p=><button key={p} className="choice" aria-pressed={p===provider} onClick={()=>setProvider(p)}>{p==="all"?"Wszyscy":agentLabel(p,catalog.data?.programs?.[p])}</button>)}</nav>
 <div role="listbox" aria-label="Modele">{rows.map((m,i)=><button key={modelChoiceKey(m)} role="option" aria-selected={i===focus} className="choice" disabled={m.disabled} onFocus={()=>{setFocus(i);setChoice(m);}} onMouseEnter={()=>setChoice(m)} onClick={()=>use(m)}><span className="row"><AgentAvatar id={m.agent} size="xs" />{m.name}</span><small>{m.disabled?"Limit wykorzystany":m.id}</small></button>)}
 {catalog.isFetching&&<p role="status">Odczyt modeli z CLI…</p>}{!catalog.isFetching&&!rows.length&&<p>Brak dostępnych modeli.</p>}</div></div>
 {active&&active.efforts.length>0&&<label>Wysiłek: {active.efforts[effortIndex(active.efforts,effort)]}<input aria-label="Wysiłek modelu" type="range" min="0" max={active.efforts.length-1} step="1" value={effortIndex(active.efforts,effort)} onChange={e=>setEffort(active.efforts[Number(e.target.value)])}/></label>}
 {catalog.isError&&<p role="alert">{String(catalog.error)}</p>}{catalog.data?.errors.map(e=><p className="muted" key={e}>{e}</p>)}
 <footer><small>⌘/Ctrl+1-9 · strzałki · Enter</small><button onClick={()=>void catalog.refetch()}>Odśwież</button><button onClick={onClose}>Zamknij</button></footer></div>;
}
