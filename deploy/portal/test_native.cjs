// Run on Linux with node --test deploy/portal/test_native.cjs.
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),readline=require("node:readline");
const {spawn}=require("node:child_process");
const session="00000000-0000-4000-8000-000000000001";
function protocolFixture() {
  const agent=process.argv[1].split("/").pop(),session=process.env.QA_SESSION;
  const output=v=>console.log(JSON.stringify(v));
  const assert=require("node:assert/strict");
  let promptId;
  const configured=new Set();
  require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
    const v=JSON.parse(line);
    if(agent==="claude"){
      if(v.type==="user"){
        for(const [flag,want] of [["--model","sample"],["--effort","high"],["--permission-mode","auto"]])assert.equal(process.argv[process.argv.indexOf(flag)+1],want);
        output({type:"system",subtype:"init",session_id:session});
        if(process.env.QA_FORM)output({type:"control_request",request_id:"ask",request:{subtype:"elicitation",message:"Pick",mode:"form",requested_schema:{type:"object"}}});
        else output({type:"control_request",request_id:"ask",request:{subtype:"can_use_tool",tool_name:"AskUserQuestion",input:{questions:[{question:"Pick",options:[{label:"Blue"}]}]}}});
      }else if(v.response?.response?.updatedInput?.answers?.Pick==="Blue" || v.response?.response?.action==="accept" && v.response.response.content.color==="Blue"){
        output({type:"result",session_id:session,result:"continued"});process.exit(0);
      }else process.exit(2);
      return;
    }
    const reply=r=>output({id:v.id,result:r});
    if(v.method==="initialize")reply({});
    if(v.method==="thread/start" || v.method==="thread/resume"){
      assert.equal(v.params.model,"sample");assert.equal(v.params.approvalsReviewer,"auto_review");assert.equal(v.params.approvalPolicy,"on-request");assert.equal(v.params.sandbox,"read-only");
      reply({thread:{id:session},model:"sample"});
    }
    if(v.method==="session/new")reply({sessionId:session});
    if(v.method==="session/load")reply({configOptions:[["model","sample"],["mode","auto"],["thought_level","high"]].map(([category,value])=>({id:category,category,type:"select",options:[{value,name:value}]}))});
    if(v.method==="session/set_config_option"){configured.add(v.params.configId+"="+v.params.value);reply({});}
    if(v.method==="turn/start"){
      assert.equal(v.params.effort,"high");reply({turn:{id:"t"}});
      output({method:"item/completed",params:{item:{id:"x",type:"mcpToolCall",server:"astralops_remote",tool:"bash",status:"completed",durationMs:90,result:{content:[{type:"text",text:JSON.stringify({exitCode:0,stdout:"fixture private content"})}]}}}});
      if(process.env.QA_FORM)output({method:"mcpServer/elicitation/request",id:201,params:{serverName:"tool",message:"Pick",mode:"form",requestedSchema:{type:"object"}}});
      else output({method:"item/tool/requestUserInput",id:201,params:{questions:[{id:"color",question:"Pick",options:[{label:"Blue"}]}]}});
    }
    if(v.method==="session/prompt"){
      assert.deepEqual([...configured],["model=sample","mode=auto","thought_level=high"]);promptId=v.id;
      output({method:"session/request_permission",id:201,params:{toolCall:{title:"Review change"},options:[{kind:"allow_once",optionId:"Blue",name:"Once"}]}});
    }
    if(v.id===201){
      if(agent==="agy" && v.result.outcome.optionId==="Blue"){
        output({method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"continued"}}}});
        output({id:promptId,result:{stopReason:"end_turn"}});
      }else if(agent==="codex" && (v.result.answers?.color.answers[0]==="Blue" || v.result.action==="accept" && v.result.content?.color==="Blue")){
        output({method:"item/completed",params:{item:{type:"agentMessage",text:"continued"}}});
        output({method:"turn/completed",params:{turn:{status:"completed"}}});
      }else process.exit(2);
    }
  });
}
for(const [client,form] of [["codex",false],["claude",false],["agy",false],["codex",true],["claude",true]])test(client+(form?" terminal form":" chat choice")+" in the waiting CLI process", {timeout:8000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"astral-native-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,client),"#!/usr/bin/env node\n("+protocolFixture.toString()+")()",{mode:0o755});
  const p=spawn(process.execPath,[path.join(__dirname,"native.cjs"),client,"turn",session],{
    env:{...process.env,PATH:dir+":"+process.env.PATH,QA_SESSION:session,QA_FORM:form?"1":""},stdio:["pipe","pipe","inherit"]});
  t.after(()=>p.kill());
  p.stdin.write(JSON.stringify({prompt:"hello",settings:{model:"sample",mode:"auto",effort:"high"}})+"\n");
  let asked=false,done,ops;
  for await(const line of readline.createInterface({input:p.stdout})){
    const msg=JSON.parse(line);
    if(msg.ask){asked=true;p.stdin.write(JSON.stringify({ticket:msg.ask.ticket,skip:false,...(form?{answers:{},content:{color:"Blue"}}:{answers:{[msg.ask.questions[0].id]:["Blue"]}})})+"\n");}
    if(msg.activity)ops=msg.activity;
    if(msg.answer)done=msg;
  }
  if(client==="codex")assert.deepEqual(ops,[{name:"astralops_remote.bash",state:"done",exit:0,lines:1,ms:90}]);
  assert(asked);assert.equal(done?.answer,"continued");assert.equal(done.binding,session);
});
