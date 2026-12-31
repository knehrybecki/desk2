//! CLI model catalogs without a user prompt or a tool-capable turn.
use super::{Agent, Config, Permission, generic, valid_model, EFFORTS};
use serde::{Deserialize, Serialize};
use serde_json::{Value,json};
use std::time::Duration;

#[derive(Debug,Clone,Serialize)]
pub struct Choice { pub agent: String,pub id:String,pub name:String,pub efforts:Vec<String>,pub program:Option<String>,
 /// The full name behind a short one: "claude-haiku-5-5" of "haiku".
 #[serde(skip_serializing_if="Option::is_none")] pub full:Option<String> }
#[derive(Serialize,Default)]
pub struct Catalog {pub models:Vec<Choice>,pub errors:Vec<String>,pub programs:std::collections::BTreeMap<String,String>}
fn agent_id(agent:Agent)->&'static str{match agent{Agent::Claude=>"claude",Agent::Codex=>"codex",Agent::Gemini=>"gemini",Agent::Opencode=>"opencode",Agent::Acp=>"acp"}}

fn choices(agent:Agent,result:&Value)->Vec<Choice>{
 if agent.acp() && let Some((models, _)) = super::rpc::models(result) {
  return models.into_iter().take(500).map(|m| Choice {
   agent: agent_id(agent).into(), id: m.id, name: m.name.chars().take(200).collect(), efforts: m.efforts, program: None, full: None,
  }).collect();
 }
 let rows=match agent {Agent::Claude=>result["models"].as_array(),Agent::Codex=>result["data"].as_array(),_=>result["models"]["availableModels"].as_array()};
 rows.into_iter().flatten().filter_map(|row|{
  if row["hidden"]==true || row["disabled"]==true{return None;}
  let (id,name,efforts)=match agent{
   Agent::Claude=>(row["value"].as_str(),row["displayName"].as_str(),row["supportedEffortLevels"].as_array()),
   Agent::Codex=>(row["model"].as_str().or(row["id"].as_str()),row["displayName"].as_str(),row["supportedReasoningEfforts"].as_array()),
   _=>(row["modelId"].as_str(),row["name"].as_str(),None)
  };
  let id=id.filter(|id|valid_model(id))?;
  let efforts=efforts.into_iter().flatten().filter_map(|e|e.as_str().or(e["reasoningEffort"].as_str())).filter(|e|EFFORTS.contains(e)).map(str::to_string).collect();
  let full=row["resolvedModel"].as_str().filter(|full|agent==Agent::Claude&&*full!=id&&valid_model(full)).map(str::to_string);
  Some(Choice{agent:agent_id(agent).into(),id:id.into(),name:name.unwrap_or(id).chars().take(200).collect(),efforts,program:None,full})
 }).take(500).collect()
}

/// No shell, no model prompt, bounded line/output/deadline. All unsolicited server requests are rejected.
pub(super) fn probe(cfg:&Config,timeout:Duration)->Result<Vec<Choice>,String>{
 let mut command=cfg.base_command();
 match cfg.agent{
  Agent::Claude=>{command.args(["-p","--input-format","stream-json","--output-format","stream-json","--verbose"]).args(super::CLAUDE_ISOLATION).args(super::CLAUDE_NO_TOOLS);}
  Agent::Codex=>{command.args(["app-server","-c","mcp_servers={}"]);}
  Agent::Gemini if super::is_agy(&cfg.program)=>{command.arg("acp").env("AGY_CLI_DISABLE_AUTO_UPDATE","true");}
  Agent::Gemini=>{command.args(["--acp","--approval-mode","default"]).env("NO_BROWSER","true");}
  Agent::Opencode=>{super::policy::opencode_command(&mut command, &crate::env::support_dir());}
  Agent::Acp=>{command.args(cfg.acp.iter().flat_map(|a|a.args.iter()));}
 }
 let mut talk=super::control::Talk::start(command,timeout)?;
 let acp=cfg.agent.acp();let mut seq=1;let mut stage=0;let mut all=vec![];let mut cursors=std::collections::BTreeSet::new();
 if cfg.agent==Agent::Claude{all=choices(cfg.agent,&talk.ask("list_models")?);}
 else{talk.send(if acp{json!({"jsonrpc":"2.0","id":seq,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"desk","version":"1"}}})}else{json!({"id":seq,"method":"initialize","params":{"clientInfo":{"name":"desk","version":"1"}}})})?;}
 while cfg.agent!=Agent::Claude{
  let message=talk.next()?;
  if message["method"].is_string() && !message["id"].is_null(){
   talk.send(json!({"jsonrpc":"2.0","id":message["id"],"error":{"code":-32601,"message":"Catalog probe does not run tools"}}))?;continue;
  }
  if message["id"].as_i64()!=Some(seq){continue;}
  if !message["error"].is_null(){return Err("CLI odmówiło odczytu katalogu. Sprawdź logowanie i wersję CLI.".into());}
  if stage==0{
   if cfg.agent==Agent::Opencode{super::policy::check_opencode(&message["result"])?;}
   seq+=1;stage=1;
   if acp{talk.send(json!({"jsonrpc":"2.0","id":seq,"method":"session/new","params":{"cwd":cfg.cwd,"mcpServers":[]}}))?;}
   else{talk.send(json!({"method":"initialized"}))?;talk.send(json!({"id":seq,"method":"model/list","params":{"limit":100,"includeHidden":false}}))?;}
  }else{
   all.extend(choices(cfg.agent,&message["result"]));
   if !acp && let Some(cursor)=message["result"]["nextCursor"].as_str().filter(|s|!s.is_empty()){
    if !cursors.insert(cursor.to_string())||cursors.len()>10{return Err("CLI zwróciło nieprawidłową paginację modeli.".into());}
    seq+=1;talk.send(json!({"id":seq,"method":"model/list","params":{"limit":100,"includeHidden":false,"cursor":cursor}}))?;
   }else{break;}
  }
 }
 if all.is_empty(){return Err("CLI nie zwróciło żadnego modelu. Nie podstawiono modeli przykładowych.".into());}
 // A generic agent goes by its own id, which also names its program.
 if let Some(acp)=&cfg.acp{for row in &mut all{row.agent=acp.id.clone();}}
 else{for row in &mut all{row.program=Some(if cfg.agent==Agent::Gemini&&super::is_agy(&cfg.program){"agy"}else{cfg.agent.program()}.into());}}
 all.dedup_by(|a,b|a.id==b.id);Ok(all)
}

#[tauri::command(async)]
pub fn chat_catalog(handle:tauri::AppHandle,agent:Option<String>,account:Option<String>,cwd:std::path::PathBuf)->Result<Catalog,String>{
 use tauri::Manager;
 super::unlocked(&handle.state::<crate::lock::Lock>())?;
 // Discovery must not read project hooks/config. ACP's required cwd is an empty temporary folder.
 let folder=tempfile::tempdir().map_err(|e|e.to_string())?;
 if !cwd.as_os_str().is_empty()&&!cwd.is_dir(){return Err("Folder projektu nie istnieje.".into());}
 let mut out=Catalog::default();
 let (agents,generic)=asked(agent.as_deref())?;
 for agent in agents{
  let name=super::pick_program(agent,crate::agents::which("agy").is_some());
  out.programs.insert(agent_id(agent).into(),name.into());
  let Some(program)=crate::agents::which(name)else{out.errors.push(format!("{name}: CLI nie jest zainstalowane."));continue;};
  let env=if name=="agy"{
   if account.as_deref().is_some_and(|a|!a.is_empty()&&a!="gemini-default"&&a!="agy-default"){return Err("Wybór innego konta Antigravity nie jest jeszcze obsługiwany.".into());}
   vec![]
  }else{crate::accounts::env_for(&crate::env::support_dir(),&crate::env::home(),agent_id(agent),account.as_deref().filter(|a|!a.is_empty()))?};
  let config=Config{agent,program,cwd:folder.path().to_owned(),model:None,effort:None,permission:Permission::Read,env,disabled_mcp:vec![],mcp:Default::default(),computer:None,acp:None};
  match probe(&config,Duration::from_secs(12)){Ok(rows)=>out.models.extend(rows),Err(e)=>out.errors.push(format!("{name}: {e}"))}
 }
 for id in generic{
  // Nobody has to have it: a missing one is no error, unlike the four above.
  let Ok((program,acp))=generic::resolve(id,&[],crate::agents::which,|_,_|String::new())else{continue;};
  let env=crate::accounts::env_for(&crate::env::support_dir(),&crate::env::home(),id,account.as_deref().filter(|a|!a.is_empty()))?;
  let config=Config{agent:Agent::Acp,program,cwd:folder.path().to_owned(),model:None,effort:None,permission:Permission::Read,env,disabled_mcp:vec![],mcp:Default::default(),computer:None,acp:Some(acp)};
  match probe(&config,Duration::from_secs(12)){Ok(rows)=>out.models.extend(rows),Err(e)=>out.errors.push(format!("{id}: {e}"))}
 }
 Ok(out)
}

/// Whose models to read: of one agent, or of every agent that is a choice in the model picker.
fn asked(agent:Option<&str>)->Result<(Vec<Agent>,Vec<&'static str>),String>{
 let full=crate::agent_catalog::CATALOG.iter().map(|e|e.id).filter(|id|crate::agent_catalog::acp_modes(id).is_some());
 let Some(agent)=agent else{return Ok((vec![Agent::Claude,Agent::Codex,Agent::Gemini,Agent::Opencode],full.collect()));};
 if let Some(id)=full.into_iter().find(|id|*id==agent){return Ok((vec![],vec![id]));}
 match Agent::deserialize(serde::de::value::StrDeserializer::<serde::de::value::Error>::new(agent)){
  Ok(agent) if agent!=Agent::Acp=>Ok((vec![agent],vec![])),
  _=>Err("Ten agent nie udostępnia katalogu modeli.".into()),
 }
}

#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn parses_real_protocol_shapes_and_ignores_placeholder_models(){
  let c=choices(Agent::Claude,&json!({"models":[{"value":"haiku","resolvedModel":"claude-haiku-5-5"},{"value":"claude-opus-5-5","resolvedModel":"claude-opus-5-5"},{"value":"odd","resolvedModel":"--bad"}]}));
  assert_eq!(c.iter().map(|m|m.full.as_deref()).collect::<Vec<_>>(),[Some("claude-haiku-5-5"),None,None]);
  let c=choices(Agent::Claude,&json!({"models":[{"value":"sonnet","displayName":"Sonnet","supportedEffortLevels":["low","high","bogus"]},{"value":"--bad"},{"value":"update","disabled":true}]}));
  assert_eq!(c.len(),1);assert_eq!(c[0].efforts,["low","high"]);
  let c=choices(Agent::Codex,&json!({"data":[{"id":"id","model":"model-1","displayName":"Model","supportedReasoningEfforts":[{"reasoningEffort":"xhigh"}]}]}));
  assert_eq!(c[0].id,"model-1");assert_eq!(c[0].efforts,["xhigh"]);
  let pool=choices(Agent::Gemini,&json!({"models":{"availableModels":[{"modelId":"pool-a","name":"Gemini Fast"},{"modelId":"pool-b","name":"Claude High"},{"modelId":"pool-c","name":"GPT Code"}]}}));
  assert_eq!(pool.iter().map(|m|m.id.as_str()).collect::<Vec<_>>(),["pool-a","pool-b","pool-c"]);
  assert!(pool.iter().all(|m|m.agent=="gemini"&&m.efforts.is_empty()));
  // Antigravity ACP 1.6+: configOptions[model] + thought_level + per-model variants in availableModels.
  let agy=choices(Agent::Gemini,&json!({
   "models":{"availableModels":[
    {"modelId":"gemini-4-neon-high","name":"Gemini Neon (High)"},
    {"modelId":"gemini-4-neon-xhigh","name":"Gemini Neon (XHigh)"},
    {"modelId":"gemini-4-neon-medium","name":"Gemini Neon (Medium)"},
    {"modelId":"gemini-4-neon-low","name":"Gemini Neon (Low)"},
    {"modelId":"gemini-4-carbon-low","name":"Gemini Carbon (Low)"},
    {"modelId":"gemini-4-carbon-medium","name":"Gemini Carbon (Medium)"},
    {"modelId":"gemini-4-carbon-high","name":"Gemini Carbon (High)"},
    {"modelId":"gemini-pro-orchestrator-neon","name":"Orchestrator (Neon)"}
   ]},
   "configOptions":[
    {"id":"model","type":"select","currentValue":"gemini-4-neon","options":[
     {"value":"gemini-4-neon","name":"Gemini Neon"},
     {"value":"gemini-4-carbon","name":"Gemini Carbon"},
     {"value":"gemini-pro-orchestrator-neon","name":"Orchestrator (Neon)"}
    ]},
    {"id":"thought_level","category":"thought_level","type":"select","currentValue":"high","options":[
     {"value":"low","name":"Low"},{"value":"medium","name":"Medium"},{"value":"high","name":"High"},{"value":"xhigh","name":"Extra"}
    ]}
   ]
  }));
  assert_eq!(agy.len(),3);
  assert_eq!(agy[0].efforts,["low","medium","high","xhigh"]);
  assert_eq!(agy[1].efforts,["low","medium","high"]);
  assert!(agy[2].efforts.is_empty());
  // ACP server with configOptions only (no availableModels): falls back to thought_level options.
  let cfg_only=choices(Agent::Gemini,&json!({
   "configOptions":[
    {"id":"model","type":"select","currentValue":"m1","options":[{"value":"m1","name":"Model 1"}]},
    {"id":"thought_level","type":"select","currentValue":"high","options":[{"value":"low"},{"value":"high"}]}
   ]
  }));
  assert_eq!(cfg_only[0].efforts,["low","high"]);
 }
 #[test]fn only_an_agent_with_known_modes_joins_the_four_built_in_ones(){
  let (built_in,generic)=asked(None).unwrap();
  assert_eq!((built_in.len(),generic),(4,vec!["mistral-vibe"]));
  assert_eq!(asked(Some("mistral-vibe")).unwrap(),(vec![],vec!["mistral-vibe"]));
  assert_eq!(asked(Some("codex")).unwrap(),(vec![Agent::Codex],vec![]));
  for id in ["goose","acp","mine"]{assert!(asked(Some(id)).is_err(),"{id}");}
 }
 /// macOS checks every new program before it runs, one after another: on a busy Mac that alone can take seconds.
 #[cfg(unix)]
 const PATIENT:Duration=Duration::from_secs(30);
 #[cfg(unix)]
 #[test]fn the_models_of_a_generic_agent_carry_its_id(){
  use std::os::unix::fs::PermissionsExt;
  let dir=tempfile::tempdir().unwrap();let file=dir.path().join("vibe-acp");
  std::fs::write(&file,"#!/usr/bin/env python3\nimport sys,json\nassert sys.argv[1:]==[]\nfor line in sys.stdin:\n m=json.loads(line)\n assert m['method'] in ('initialize','session/new')\n r={'protocolVersion':1} if m['method']=='initialize' else {'sessionId':'s','configOptions':[{'id':'model','type':'select','currentValue':'spark','options':[{'value':'spark','name':'Spark'}]},{'id':'thinking','category':'thought_level','type':'select','currentValue':'high','options':[{'value':'low'},{'value':'high'}]}]}\n print(json.dumps({'jsonrpc':'2.0','id':m['id'],'result':r}),flush=True)\n").unwrap();
  std::fs::set_permissions(&file,std::fs::Permissions::from_mode(0o700)).unwrap();
  let acp=Some(generic::AcpAgent{id:"mistral-vibe".into(),args:vec![]});
  let cfg=Config{agent:Agent::Acp,program:file,cwd:dir.path().into(),model:None,effort:None,permission:Permission::Read,env:vec![],disabled_mcp:vec![],mcp:Default::default(),computer:None,acp};
  let rows=probe(&cfg,PATIENT).unwrap();
  assert_eq!((rows.len(),rows[0].agent.as_str(),rows[0].id.as_str(),rows[0].program.as_deref()),(1,"mistral-vibe","spark",None));
  assert_eq!(rows[0].efforts,["low","high"]);
 }
 #[cfg(unix)]
 #[test]fn fake_cli_lists_without_a_prompt_or_tools_and_is_stopped(){
  use std::os::unix::fs::PermissionsExt;
  let dir=tempfile::tempdir().unwrap();let file=dir.path().join("fake");
  std::fs::write(&file,"#!/usr/bin/env python3\nimport sys,json\nfor line in sys.stdin:\n m=json.loads(line)\n assert m['type']=='control_request' and m['request']['subtype']=='list_models'\n print(json.dumps({'type':'control_response','response':{'subtype':'success','request_id':m['request_id'],'response':{'models':[{'value':'small','displayName':'Small'}]}}}),flush=True)\n").unwrap();
  std::fs::set_permissions(&file,std::fs::Permissions::from_mode(0o700)).unwrap();
  let cfg=Config{agent:Agent::Claude,program:file,cwd:dir.path().into(),model:None,effort:None,permission:Permission::Read,env:vec![],disabled_mcp:vec![],mcp:Default::default(),computer:None,acp:None};
  assert_eq!(probe(&cfg,PATIENT).unwrap()[0].id,"small");
 }
}
