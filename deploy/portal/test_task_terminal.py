import asyncio
import json
import sys
import unittest
from unittest.mock import patch

import chat
import task_terminal
import threads
from test_chat import ChatTests as _Base


class TerminalHandoff(unittest.TestCase):
    setUp = _Base.setUp

    def test_pending_form_round_trip(self):
        async def main():
            ws,client="ws_1","codex"
            thread=threads.add(ws,client,"room")
            row,run=chat.reserve(ws,client,"request","one task",thread)
            ticket="00000000-0000-4000-8000-000000000001"
            card={"ticket":ticket,"title":"Pick a branch","detail":"tool","questions":[],"form":{
                "mode":"form","schema":{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}}}
            script=self.root/"run.sh"
            script.write_text("read -r first\necho '"+json.dumps({"ask":card})+"'\nread -r reply\n"+
                "case \"$reply\" in *selected-branch*) echo '{\"binding\":\"00000000-0000-4000-8000-000000000002\",\"answer\":\"continued\"}';; *) exit 2;; esac\n")
            sock=self.root/"task.sock"
            with patch.object(chat.projects,"INSTALL",self.root),patch.object(chat.projects,"core") as connect:
                task=asyncio.create_task(chat.execute(ws,client,row,run))
                for _ in range(150):
                    if run in chat.waiting:break
                    await asyncio.sleep(.01)
                public=chat.history(ws,client,0,0,thread)["items"][0]["interaction"]
                self.assertEqual(public,{"ticket":ticket,"title":"Pick a branch","terminalOnly":True})
                with self.assertRaises(chat.Busy):threads.claim_terminal(ws,client,thread,row+1)
                threads.claim_terminal(ws,client,thread,row)
                threads.bind_terminal(thread,"term_ab")
                self.assertEqual(threads.terminal_target(ws,client,"term_ab"),"live:"+run)
                server=await asyncio.start_unix_server(chat.terminal_request,path=sock)
                async with server:
                    cmd="import task_terminal as t,sys;t.SOCKET=sys.argv[1];t.console(*sys.argv[2:])"
                    async def console(term,inputs):
                        proc=await asyncio.create_subprocess_exec(sys.executable,"-c",cmd,str(sock),term,run,
                            stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
                        out,err=await asyncio.wait_for(proc.communicate(inputs),5)
                        return out,err
                    out,_=await console("term_wrong",b"")
                    self.assertNotIn(b"Pick a branch",out)
                    out,err=await console("term_ab",b"selected-branch\n")
                    self.assertFalse(err,err)
                    self.assertIn(b"Pick a branch",out)
                    await asyncio.wait_for(task,5)
                turns=chat.history(ws,client,0,0,thread)["items"]
                self.assertEqual(len(turns),1)
                self.assertEqual((turns[0]["id"],turns[0]["answer"],turns[0]["replies"][0]["channel"]),(row,"continued","terminal"))
                self.assertNotIn("selected-branch",json.dumps(turns))
                self.assertEqual(connect.call_count,1)
                chat.initialize()
                self.assertEqual(chat.history(ws,client,0,0,thread)["items"][0]["replies"][0]["channel"],"terminal")
        asyncio.run(main())

del _Base
