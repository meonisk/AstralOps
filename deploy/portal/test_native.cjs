// Run on Linux with node --test deploy/portal/test_native.cjs.
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),readline=require("node:readline");
const {spawn}=require("node:child_process");
const session="00000000-0000-4000-8000-000000000001";
function protocolFixture() {
  const agent=process.argv[1].split("/").pop(),session=process.env.QA_SESSION;
  const output=v=>console.log(JSON.stringify(v));
  let promptId;
  require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
    const v=JSON.parse(line);
    if(agent==="claude"){
      if(v.type==="user"){
        output({type:"system",subtype:"init",session_id:session});
        output({type:"control_request",request_id:"ask",request:{subtype:"can_use_tool",tool_name:"AskUserQuestion",input:{questions:[{question:"Pick",options:[{label:"Blue"}]}]}}});
      }else if(v.response?.response?.updatedInput?.answers?.Pick==="Blue"){
        output({type:"result",session_id:session,result:"continued"});process.exit(0);
      }else process.exit(2);
      return;
    }
    const reply=r=>output({id:v.id,result:r});
    if(v.method==="initialize")reply({});
    if(v.method==="thread/start" || v.method==="thread/resume")reply({thread:{id:session}});
    if(v.method==="session/new")reply({sessionId:session});
    if(v.method==="session/load")reply({});
    if(v.method==="turn/start"){
      reply({turn:{id:"t"}});
      output({method:"item/tool/requestUserInput",id:201,params:{questions:[{id:"color",question:"Pick",options:[{label:"Blue"}]}]}});
    }
    if(v.method==="session/prompt"){
      promptId=v.id;
      output({method:"session/request_permission",id:201,params:{toolCall:{title:"Review change"},options:[{kind:"allow_once",optionId:"Blue",name:"Once"}]}});
    }
    if(v.id===201){
      if(agent==="agy" && v.result.outcome.optionId==="Blue"){
        output({method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"continued"}}}});
        output({id:promptId,result:{stopReason:"end_turn"}});
      }else if(agent==="codex" && v.result.answers.color.answers[0]==="Blue"){
        output({method:"item/completed",params:{item:{type:"agentMessage",text:"continued"}}});
        output({method:"turn/completed",params:{turn:{status:"completed"}}});
      }else process.exit(2);
    }
  });
}
for(const client of ["codex","claude","agy"])test(client+" answers in the waiting CLI process", {timeout:8000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"astral-native-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,client),"#!/usr/bin/env node\n("+protocolFixture.toString()+")()",{mode:0o755});
  const p=spawn(process.execPath,[path.join(__dirname,"native.cjs"),client,"turn",session],{
    env:{...process.env,PATH:dir+":"+process.env.PATH,QA_SESSION:session},stdio:["pipe","pipe","inherit"]});
  t.after(()=>p.kill());
  p.stdin.write(JSON.stringify({prompt:"hello"})+"\n");
  let asked=false,done;
  for await(const line of readline.createInterface({input:p.stdout})){
    const msg=JSON.parse(line);
    if(msg.ask){asked=true;p.stdin.write(JSON.stringify({ticket:msg.ask.ticket,skip:false,answers:{[msg.ask.questions[0].id]:["Blue"]}})+"\n");}
    if(msg.answer)done=msg;
  }
  assert(asked);assert.equal(done?.answer,"continued");assert.equal(done.binding,session);
});
