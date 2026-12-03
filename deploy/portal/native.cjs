// Runs in the project's private CLI container. Only conversation text leaves the adapter.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const {spawn} = require("node:child_process");
const readline = require("node:readline");
const {randomUUID} = require("node:crypto");
const [client, action, native = ""] = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const result = value => process.stdout.write(JSON.stringify(value)+"\n");
const mcp = {name:"astralops_remote",command:"socat",args:["STDIO","UNIX-CONNECT:/bridge/mcp.sock"],env:[]};
const hint = "Работай с файлами проекта через инструменты astralops_remote. Для записи файлов используй write, edit или multiedit.";
const codexConfig = ["-c",'mcp_servers.astralops_remote.command="socat"',"-c",'mcp_servers.astralops_remote.args=["STDIO","UNIX-CONNECT:/bridge/mcp.sock"]'];
let settings={};
const effortNames=["none","minimal","low","medium","high","xhigh","max"];
const codeName=v=>typeof v==="string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,119}$/.test(v);
function modelOption(id,label,efforts=[],isDefault=false,defaultEffort){
  return codeName(id)?{id,label:String(label||id).slice(0,100),efforts:efforts.filter(x=>effortNames.includes(x)),isDefault,defaultEffort}:null;
}
const callNames={commandExecution:"Терминал",fileChange:"Изменение файлов",webSearch:"Поиск в интернете"};
function codexOperation(item){
  const name=item.type==="mcpToolCall" && item.server==="astralops_remote" && codeName(item.tool)?"astralops_remote."+item.tool:callNames[item.type];
  if(!name)return null;
  let exit=item.exitCode,lines;
  if(item.type==="mcpToolCall" && item.tool==="bash"){
    const text=item.result?.content?.find(c=>c.type==="text")?.text;
    if(typeof text==="string" && text.length<=262144){try{const output=JSON.parse(text);exit=output.exitCode;
      if(typeof output.stdout==="string")lines=output.stdout?output.stdout.trimEnd().split("\n").length:0;}catch{}}
  }
  return {name,state:item.status==="failed" || item.status==="declined" || Number.isInteger(exit) && exit!==0?"failed":item.status==="inProgress"?"running":"done",
    ...(Number.isInteger(exit)?{exit}:{}),...(Number.isInteger(lines)?{lines}:{}),...(Number.isFinite(item.durationMs)?{ms:item.durationMs}:{})};
}
const operations=new Map();
function record(id,op){
  if(typeof id!=="string" || !op)return;
  if(!operations.has(id) && operations.size>=64)operations.delete(operations.keys().next().value);
  operations.set(id,{...operations.get(id),...op});
  result({activity:[...operations.values()]});
}
let child;
let diagnostic = "";
let input;
const responses=new Map();
function listen(){
  return new Promise((resolve,reject)=>{
    input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
    let first=true;
    input.on("line",line=>{
      let msg;try{msg=JSON.parse(line);}catch{return;}
      if(first){first=false;settings=msg.settings||{};resolve(msg.prompt);return;}
      const cb=responses.get(msg.ticket);
      if(cb){responses.delete(msg.ticket);cb(msg);}
    });
    input.on("close",()=>{if(first)reject(Error("Missing task"));for(const cb of responses.values())cb({skip:true});responses.clear();});
  });
}
function ask(title,questions,detail="",form){
  const ticket=randomUUID();
  return new Promise(resolve=>{responses.set(ticket,resolve);result({ask:{ticket,title,questions,detail,form}});});
}
async function elicitation(title,source,mode,schema,url){
  const form=mode==="url"?{mode,url}:{mode:"form",schema};
  if(form.mode==="form" && (schema==null || typeof schema!=="object"))throw Error("Invalid elicitation schema");
  const a=await ask(title||"Запрос инструмента",[],source||"",form);
  return a.skip?{action:"decline"}:mode==="url"?{action:"accept"}:{action:"accept",content:a.content};
}
function question(id,title,options=[],multi=false,free=false,secret=false){
  return {id,title,options,multi,free:free || !options.length,secret};
}
const choice=(value,label=value,description="")=>({value,label,description});
function askFields(list){
  return list.map((q,i)=>question(String(i),q.question,(q.options||[]).map(o=>choice(o.label,o.label,o.description)),!!q.multiSelect,!!q.isOther,!!q.isSecret));
}
async function serverReply(msg){
  const v=msg.params;
  if(msg.method==="session/request_permission"){
    const once=v.options.filter(o=>["allow_once","reject_once"].includes(o.kind));
    const options=(once.length?once:v.options).map(o=>choice(o.optionId,o.name,["allow_always","reject_always"].includes(o.kind)?"Для последующих запросов":""));
    if(!options.length)return {outcome:{outcome:"cancelled"}};
    const a=await ask("Разрешение Antigravity",[question("decision",v.toolCall.title,options)],JSON.stringify(v.toolCall.rawInput||{},null,2));
    return {outcome:a.skip?{outcome:"cancelled"}:{outcome:"selected",optionId:a.answers.decision[0]}};
  }
  if(msg.method==="item/tool/requestUserInput"){
    const a=await ask("Вопрос Codex",askFields(v.questions));
    return {answers:a.skip?{}:Object.fromEntries(v.questions.map((q,i)=>[q.id,{answers:a.answers[String(i)]}]))};
  }
  if(["item/commandExecution/requestApproval","item/fileChange/requestApproval","item/permissions/requestApproval"].includes(msg.method)){
    const detail=[v.command,v.cwd,v.grantRoot,v.reason,v.permissions && JSON.stringify(v.permissions,null,2)].filter(Boolean).join("\n");
    const options=[choice("decline","Отклонить")];
    if(v.command || v.grantRoot || v.permissions)options.unshift(choice("accept","Разрешить один раз"));
    const a=await ask("Разрешение Codex",[question("decision","Разрешить запрошенное действие?",options)],detail || "CLI не указал детали операции.");
    const yes=!a.skip && a.answers.decision[0]==="accept";
    if(msg.method==="item/permissions/requestApproval"){if(!yes)throw Error("Declined");return {permissions:v.permissions,scope:"turn"};}
    return {decision:yes?"accept":"decline"};
  }
  if(msg.method==="mcpServer/elicitation/request"){
    return elicitation(v.message,v.serverName,v.mode,v.requestedSchema,v.url);
  }
  throw Error("Unsupported server request");
}
function start(args) {
  child = spawn(client,args,{stdio:["pipe","pipe","pipe"]});
  child.stderr.on("data",b=>{diagnostic=(diagnostic+b).slice(-4096);});
  child.stdin.on("error",()=>{});
  return child;
}
function textContent(parts) {
  if(typeof parts==="string")return parts;
  return Array.isArray(parts)?parts.filter(p=>p && p.type==="text").map(p=>p.text).join("\n"):"";
}
function metadata(id,title) {
  return uuid.test(id)?{id,title:String(title || "Чат CLI").split("\n")[0].slice(0,100)}:null;
}
function claudeFile(id) {
  return path.join(process.env.HOME,".claude","projects","-work",id+".jsonl");
}
async function claudeLog(id, titleOnly=false) {
  const turns=[];
  let current;
  const stream=fs.createReadStream(claudeFile(id),{encoding:"utf8"});
  try {
    for await(const line of readline.createInterface({input:stream,crlfDelay:Infinity})) {
      if(!line.trim())continue;
      let e;
      try{e=JSON.parse(line);}catch{continue;} // A live writer may still be appending the last line.
      if(e.sessionId!==id || e.isSidechain || e.isMeta)continue;
      const body=textContent(e.message?.content);
      if(!body)continue;
      if(e.type==="user") {
        current={key:e.uuid,prompt:body,answer:"",stamp:e.timestamp};
        turns.push(current);
        if(titleOnly)break;
      }else if(e.type==="assistant" && current)current.answer+=(current.answer?"\n":"")+body;
    }
  }finally{stream.destroy();}
  return turns;
}
async function rpc(args,onUpdate,work) {
  const p=start(args), pending=new Map();let seq=0,ended=false;
  const send=message=>p.stdin.write(JSON.stringify({jsonrpc:"2.0",...message})+"\n");
  const call=(method,params)=>new Promise((resolve,reject)=>{
    if(ended){reject(Error("CLI disconnected"));return;}
    pending.set(++seq,{resolve,reject});send({id:seq,method,params});
  });
  const reader=readline.createInterface({input:p.stdout});
  reader.on("line",line=>{
    let msg;try{msg=JSON.parse(line);}catch{return;}
    if(msg.method && msg.id!=null){
      serverReply(msg).then(value=>{if(!ended)send({id:msg.id,result:value});})
        .catch(()=>{if(!ended)send({id:msg.id,error:{code:-32601,message:"Unsupported client operation"}});});
    }else if(msg.method)onUpdate(msg);
    else if(pending.has(msg.id)){
      const cb=pending.get(msg.id);pending.delete(msg.id);
      if(msg.error)cb.reject(Error(String(msg.error.message)));else cb.resolve(msg.result);
    }
  });
  function close(){ended=true;for(const cb of pending.values())cb.reject(Error("CLI disconnected"));pending.clear();}
  p.once("close",close);p.once("error",close);
  try{return await work(call,send);}finally{p.stdin.end();p.kill();reader.close();}
}
async function codexSession(prompt) {
  let answer="",complete;
  return rpc([...codexConfig,"app-server"],msg=>{
    if(action==="turn" && (msg.method==="item/started" || msg.method==="item/completed")){
      const item=msg.params.item;
      record(item.id,codexOperation(item));
      if(msg.method==="item/completed" && item.type==="agentMessage"){
        if(item.phase==="commentary")result({progress:(item.text||"").slice(0,4096)});
        else answer=item.text;
      }
    }
    if(msg.method==="turn/completed")complete?.(msg.params.turn);
  },async(call,send)=>{
    await call("initialize",{clientInfo:{name:"astralops",version:"1"}});send({method:"initialized",params:{}});
    if(action==="list"){
      let accountStatus="unknown";
      try{
        const state=await call("account/read",{refreshToken:false});
        accountStatus=state.account ? (state.account.type==="chatgpt"?"chatgpt":state.account.type==="apiKey"?"api_key":"signed_in") :
          state.requiresOpenaiAuth===true?"signed_out":"unknown";
      }catch{ /* The catalogue is usable if the account endpoint is unavailable. */ }
      const threads=[];let cursor=null;
      do{
        const page=await call("thread/list",{cwd:"/work",limit:100,cursor});
        for(const t of page.data)if(t.cwd==="/work")threads.push(metadata(t.id,t.name || t.preview));
        cursor=page.nextCursor;
      }while(cursor && threads.length<500);
      const models=[];let next=null;
      try{do{
        const page=await call("model/list",{limit:100,cursor:next});
        for(const m of page.data)if(!m.hidden)models.push(modelOption(m.model,m.displayName,(m.supportedReasoningEfforts||[]).map(e=>e.reasoningEffort),!!m.isDefault,m.defaultReasoningEffort));
        next=page.nextCursor;
      }while(next && models.length<200);}catch{}
      return {threads:threads.filter(Boolean),limited:!!cursor,accountStatus,catalog:{models:models.filter(Boolean)}};
    }
    if(action==="turn"){
      const opts={cwd:"/work",developerInstructions:hint,sandbox:"read-only",approvalPolicy:"on-request",approvalsReviewer:settings.mode==="auto"?"auto_review":"user",...(settings.model?{model:settings.model}:{})};
      const opened=await call(native?"thread/resume":"thread/start",native?{...opts,threadId:native}:opts);
      const id=opened.thread.id;
      if(!uuid.test(id) || (native && native!==id))throw Error("Invalid CLI session");
      result({binding:id,model:opened.model});
      const done=new Promise(resolve=>{complete=resolve;child.once("close",()=>resolve({status:"failed"}));});
      await call("turn/start",{threadId:id,...(settings.effort?{effort:settings.effort}:{}),input:[{type:"text",text:prompt,text_elements:[]}]});
      const turn=await done;
      if(turn.status!=="completed" || !answer)throw Error(turn.error?.message || "Turn failed");
      return {binding:id,answer:answer.slice(0,131072),durationMs:turn.durationMs};
    }
    const {thread}=await call("thread/read",{threadId:native,includeTurns:true});
    if(thread.id!==native || thread.cwd!=="/work")throw Error("Wrong scope");
    return {turns:thread.turns.flatMap(t=>{
      const user=t.items.filter(i=>i.type==="userMessage").map(i=>textContent(i.content)).join("\n");
      const answer=t.items.filter(i=>i.type==="agentMessage" && i.phase!=="commentary").map(i=>i.text).join("\n");
      return user?[{key:t.id,prompt:user,answer,progress:t.items.filter(i=>i.type==="agentMessage" && i.phase==="commentary").at(-1)?.text?.slice(0,4096),activity:t.items.map(codexOperation).filter(Boolean).slice(-64),durationMs:t.durationMs}]:[];
    })};
  });
}
function commandNames(items){
  if(!Array.isArray(items))return [];
  return [...new Set(items.map(item=>item?.name).filter(name=>
    typeof name==="string" && /^[a-z0-9][a-z0-9_:-]{0,119}$/i.test(name)))];
}
async function claudeCatalog(){
  const p=start(["--print","--verbose","--input-format","stream-json","--output-format","stream-json"]);
  const lines=readline.createInterface({input:p.stdout});
  try{
    p.stdin.write(JSON.stringify({type:"control_request",request_id:"models",request:{subtype:"initialize"}})+"\n");
    for await(const line of lines){
      const m=JSON.parse(line);
      if(m.type==="control_response" && m.response?.request_id==="models"){
        return {commands:commandNames(m.response.response?.commands),models:(m.response.response?.models||[]).map(o=>modelOption(o.value,o.displayName,o.supportedEffortLevels||[],o.value==="default")).filter(Boolean)};
      }
    }
  }finally{lines.close();p.stdin.end();p.kill();}
  return {models:[]};
}
async function printed(prompt) {
  const args=["--print","--verbose","--output-format","stream-json","--input-format","stream-json","--permission-prompt-tool","stdio","--permission-mode",settings.mode||"default",...(settings.model?["--model",settings.model]:[]),...(settings.effort?["--effort",settings.effort]:[]),"--disable-slash-commands","--strict-mcp-config","--mcp-config","/bridge/mcp.json",
     "--append-system-prompt",hint,
     ...(native?["--resume",native]:["--session-id",randomUUID()])];
  const p=start(args);
  const closed=new Promise((resolve,reject)=>{p.once("close",resolve);p.once("error",reject);});
  let id=native,answer="",failed=false;
  const send=msg=>p.stdin.write(JSON.stringify(msg)+"\n");
  send({type:"user",message:{role:"user",content:prompt},parent_tool_use_id:null,session_id:""});
  for await(const line of readline.createInterface({input:p.stdout,crlfDelay:Infinity})){
    let e;try{e=JSON.parse(line);}catch{continue;}
    for(const block of Array.isArray(e.message?.content)?e.message.content:[]){
      if(e.type==="assistant" && block.type==="tool_use" && codeName(block.name))record(block.id,{name:block.name,state:"running"});
      if(e.type==="user" && block.type==="tool_result" && operations.has(block.tool_use_id))record(block.tool_use_id,{state:block.is_error?"failed":"done"});
    }
    const handle=e.type==="system" && e.subtype==="init"?e.session_id:undefined;
    if(handle && uuid.test(handle)){id=handle;result({binding:id,model:e.model});}
    if(e.type==="control_request"){
      const r=e.request;
      let response={behavior:"deny",message:"Оператор отклонил запрос"};
      if(r.subtype==="elicitation"){
        response=await elicitation(r.message,r.mcp_server_name,r.mode,r.requested_schema,r.url);
      }else if(r.subtype==="can_use_tool"){
        if(r.tool_name==="AskUserQuestion" && Array.isArray(r.input.questions)){
          const a=await ask("Вопрос Claude Code",askFields(r.input.questions));
          if(!a.skip)response={behavior:"allow",updatedInput:{...r.input,answers:Object.fromEntries(r.input.questions.map((q,i)=>[q.question,a.answers[String(i)].join(", ")]))}};
        }else{
          const a=await ask("Разрешение Claude Code",[question("decision",r.tool_name,[choice("allow","Разрешить один раз"),choice("deny","Отклонить")])],JSON.stringify(r.input,null,2));
          if(!a.skip && a.answers.decision[0]==="allow")response={behavior:"allow",updatedInput:r.input};
        }
      }
      send({type:"control_response",response:{subtype:"success",request_id:e.request_id,response}});
    }
    if(e.type==="result"){answer=e.result || "";failed=!!e.is_error;if(e.session_id)id=e.session_id;p.stdin.end();}
  }
  if(await closed || failed)throw Error(answer||"Agent failed");
  if(!uuid.test(id)||!answer)throw Error("Missing session or response");
  return {binding:id,answer:answer.slice(0,131072)};
}
function acpOptions(session,kind){
  const cfg=session.configOptions?.find(c=>c.type==="select" && c.category===kind);
  if(cfg){
    const choices=(cfg.options||[]).flatMap(o=>o.options||[o]).filter(o=>codeName(o.value));
    return {key:cfg.id,options:choices.map(o=>({id:o.value,label:o.name||o.value,isDefault:o.value===cfg.currentValue}))};
  }
  const legacy=kind==="model"?session.models:kind==="mode"?session.modes:null;
  const rows=legacy?.availableModels || legacy?.availableModes || [];
  return {options:rows.map(o=>({id:o.modelId||o.id,label:o.name,isDefault:(o.modelId||o.id)===(legacy.currentModelId||legacy.currentModeId)})).filter(o=>codeName(o.id))};
}
function acpCatalog(session){
  const efforts=acpOptions(session,"thought_level").options.map(o=>o.id).filter(x=>effortNames.includes(x));
  return {models:acpOptions(session,"model").options.map(o=>modelOption(o.id,o.label,efforts,o.isDefault)),
    modes:acpOptions(session,"mode").options.filter(o=>!(/danger|bypass|unrestricted|yolo/i.test(o.id+" "+o.label)))};
}
async function antigravity(prompt){
  const turns=[];let answer="",replay=true,lastRole="",commands;
  return rpc(["acp"],msg=>{
    if(msg.method!=="session/update")return;
    const update=msg.params.update, type=update.sessionUpdate, text=update.content?.type==="text"?update.content.text:"";
    if(type==="available_commands_update"){
      commands=commandNames(update.availableCommands);
      return;
    }
    if(action==="list")return;
    if(!replay && (type==="tool_call" || type==="tool_call_update")){
      const previous=operations.get(update.toolCallId);
      if(type==="tool_call" || previous)record(update.toolCallId,{name:codeName(update.kind)?update.kind:previous?.name||"Инструмент",state:update.status==="failed"?"failed":update.status==="completed"?"done":"running"});
    }
    if(!text)return;
    if(type==="user_message_chunk" && replay){
      if(lastRole!=="user")turns.push({key:String(turns.length),prompt:"",answer:""});
      turns.at(-1).prompt+=text;lastRole="user";
    }
    if(type==="agent_message_chunk"){
      if(replay && turns.length)turns.at(-1).answer+=text;
      else if(!replay)answer+=text;
      lastRole="agent";
    }
  },async call=>{
    await call("initialize",{protocolVersion:1,clientCapabilities:{}});
    if(action==="list"){
      let cursor;const threads=[];
      do{
        const page=await call("session/list",{cwd:"/work",...(cursor?{cursor}:{})});
        for(const t of page.sessions)if(t.cwd==="/work")threads.push(metadata(t.sessionId,t.title));
        cursor=page.nextCursor;
      }while(cursor && threads.length<500);
      let catalog;
      const first=threads.find(Boolean);
      if(first){try{catalog=acpCatalog(await call("session/load",{cwd:"/work",sessionId:first.id,mcpServers:[mcp]}));}catch{}}
      return {threads:threads.filter(Boolean),limited:!!cursor,catalog:catalog && {...catalog,commands}};
    }
    const opts={cwd:"/work",mcpServers:[mcp]};
    let id=native;
    let session=id?await call("session/load",{...opts,sessionId:id}):await call("session/new",opts);
    if(!id)id=session.sessionId;
    if(action==="read")return {turns};
    if(!uuid.test(id))throw Error("Unknown session");
    result({binding:id,catalog:{...acpCatalog(session),commands}});
    for(const [kind,value] of [["model",settings.model],["mode",settings.mode],["thought_level",settings.effort]]){
      if(!value)continue;
      const {key,options}=acpOptions(session,kind);
      if(!options.some(o=>o.id===value))throw Error("Unavailable session setting");
      if(key){const updated=await call("session/set_config_option",{sessionId:id,configId:key,value});session={...session,...updated};}
      else if(kind==="model")await call("session/set_model",{sessionId:id,modelId:value});
      else await call("session/set_mode",{sessionId:id,modeId:value});
    }
    replay=false;
    const done=await call("session/prompt",{sessionId:id,prompt:[{type:"text",text:prompt}]});
    if(done.stopReason!=="end_turn" || !answer)throw Error("No final answer");
    return {binding:id,answer:answer.slice(0,131072)};
  });
}
async function main(){
  if(!["codex","claude","agy"].includes(client)||!["list","read","turn"].includes(action)||
    (native && !uuid.test(native))||(action==="read" && !native))throw Error("Invalid operation");
  const prompt=action==="turn"?await listen():"";
  if(client==="agy")return antigravity(prompt);
  if(client==="codex")return codexSession(prompt);
  if(action==="turn")return printed(prompt);
  if(action==="read")return {turns:await claudeLog(native)};
  const catalog=await claudeCatalog();
  const dir=path.dirname(claudeFile(""));
  let names;try{names=fs.readdirSync(dir);}catch(e){if(e.code==="ENOENT")return {threads:[],catalog};throw e;}
  const ids=names.filter(n=>n.endsWith(".jsonl") && uuid.test(n.slice(0,-6))).map(n=>n.slice(0,-6));
  ids.sort((a,b)=>fs.statSync(claudeFile(b)).mtimeMs-fs.statSync(claudeFile(a)).mtimeMs);
  const threads=[];
  for(const id of ids.slice(0,500)){const [first]=await claudeLog(id,true);if(first)threads.push(metadata(id,first.prompt));}
  return {threads,limited:ids.length>500,catalog};
}
main().then(data=>result(data)).catch(e=>{
  const auth=/authentication|unauthorized|401|not logged in|\/login|please sign in|missing bearer|not authenticated|sign in with/i.test(diagnostic+" "+String(e.message));
  result({error:auth?"login_required":"native_unavailable"});process.exitCode=1;
}).finally(()=>{input?.close();process.stdin.pause();if(child && child.exitCode==null)child.kill();});
