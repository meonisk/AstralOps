import asyncio
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import changes
import chat
import threads


class ChatTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        for obj,key,value in [(chat,"STORE",self.root/"chat.sqlite"),(changes,"ROOT",self.root/"journal")]:
            p=patch.object(obj,key,value)
            p.start()
            self.addCleanup(p.stop)
        chat.initialize()

    def test_command_catalog_is_scoped_and_survives_partial_updates(self):
        with patch.object(threads,"catalogues",{}):
            threads.remember_catalog("ws_a","claude",{"commands":["model","project:check","model","bad\ninput",None]})
            threads.remember_catalog("ws_a","claude",{"models":[]})
            self.assertEqual(threads.catalog("ws_a","claude")["commands"],["model","project:check"])
            self.assertEqual(threads.catalog("ws_b","claude")["commands"],[])
            self.assertEqual(threads.catalog("ws_a","codex")["commands"],[])
            threads.remember_catalog("ws_a","claude",{"commands":[]})
            self.assertEqual(threads.catalog("ws_a","claude")["commands"],[])

    def test_retry_busy_recovery_and_context(self):
        row,run=chat.reserve("ws_1","codex","first","task")
        self.assertEqual(chat.reserve("ws_1","codex","first","task"),(row,None))
        with self.assertRaises(chat.Busy):
            chat.reserve("ws_1","codex","second","other")
        with self.assertRaises(ValueError):
            chat.reserve("ws_1","claude","first","other")
        self.assertEqual(chat.initialize(),[run])
        chat.finish(run,"done","","old answer")
        follow,_=chat.reserve("ws_1","codex","next","follow up")
        self.assertIn(b"old answer",chat.instructions("ws_1","codex",follow))
        self.assertFalse(chat.history("ws_1","agy",0,0)["items"])
        self.assertFalse(chat.history("ws_2","codex",0,0)["items"])
        self.assertEqual([i["id"] for i in chat.history("ws_1","codex",row,0)["items"]],[follow])

    def test_preferences_belong_to_thread_and_snapshot_to_turn(self):
        ws,agent="ws_pref","codex"
        threads.remember_catalog(ws,agent,{"models":[{"id":"sample","efforts":["high"],"isDefault":True}]})
        one=threads.add(ws,agent,"one")
        other=threads.add(ws,agent,"other")
        prefs={"model":"sample","effort":"high","mode":"auto"}
        with self.assertRaises(ValueError):chat.reserve(ws,agent,"bad","task",one,{**prefs,"mode":"invalid"})
        row,run=chat.reserve(ws,agent,"once","task",one,prefs)
        self.assertEqual(chat.reserve(ws,agent,"once","task",one,prefs),(row,None))
        self.assertEqual(chat.history(ws,agent,0,0,one)["items"][0]["settings"],prefs)
        self.assertEqual(next(t for t in threads.public(ws,agent) if t["id"]==other)["settings"],{})
        chat.finish(run,"done","","finished")
        self.assertIsNotNone(chat.history(ws,agent,0,0,one)["items"][0]["duration_ms"])
        with self.assertRaises(ValueError):chat.reserve(ws,agent,"wrong","task",one,{**prefs,"effort":"max"})

    def test_attribution_and_inline_revision(self):
        row,run=chat.reserve("ws_1","codex","first","task")
        same={"filePath":"/workspace/sample","type":"create","content":"new\n"}
        with patch.dict(os.environ,ASTRALOPS_CHAT_RUN=""):
            changes.record("ws_1","filesystem","write",same)
            changes.record("ws_1","claude","write",{**same,"filePath":"/workspace/other"})
        with patch.dict(os.environ,ASTRALOPS_CHAT_RUN=run):
            changes.record("ws_1","codex","write",same)
            changes.record("ws_1","codex","write",{**same,"originalFile":"new\n","type":"update","content":"changed\n"})
        turn=chat.history("ws_1","codex",0,0)["items"][0]
        self.assertEqual(turn["id"],row)
        self.assertEqual(len(turn["files"]),1)
        revision=turn["files"][0]["revision"]
        self.assertIn("+changed",changes.read("ws_1",key=revision)["patch"])
        self.assertEqual(len(changes.read("ws_1")["items"]),3)

    def test_worker_stdin_and_error_privacy(self):
        async def run():
            script=self.root/"run.sh"
            for idx,(body,status,code) in enumerate([
                ('read -r line; echo \'{"binding":"00000000-0000-4000-8000-000000000001","answer":"actual-answer"}\'',"done",""),
                ('read -r line; echo \'{"error":"login_required"}\'; echo private-diagnostic >&2; exit 1',"failed","login_required"),
                ('read -r line; echo private-diagnostic >&2; exit 2',"failed","agent_failed")]):
                script.write_text(body)
                row,key=chat.reserve("ws_1","agy",str(idx),"hello")
                with patch.object(chat.projects,"INSTALL",self.root),patch.object(chat.projects,"core"):
                    await chat.execute("ws_1","agy",row,key)
                t=chat.history("ws_1","agy",row-1,0)["items"][0]
                self.assertEqual((t["status"],t["code"]),(status,code))
                self.assertNotIn("private-diagnostic",t["answer"])
                if status=="done": self.assertEqual(t["answer"],"actual-answer")
        asyncio.run(run())

    def test_native_scope_and_deduplication(self):
        native="00000000-0000-4000-8000-000000000001"
        threads.discover("ws_1","claude",[{"id":native,"title":"Imported"}])
        thread=threads.public("ws_1","claude")[0]["id"]
        row,run=chat.reserve("ws_1","claude","k","same",thread)
        chat.finish(run,"done","","A")
        notes=[{"key":"1","prompt":"same","answer":"A"},{"key":"2","prompt":"same","answer":"B"}]
        for _ in range(2):threads.import_turns("ws_1","claude",thread,native,notes)
        self.assertEqual(["A","B"],[t["answer"] for t in chat.history("ws_1","claude",0,0,thread)["items"]])
        with self.assertRaises(ValueError):chat.history("ws_2","claude",0,0,thread)
        second=threads.add("ws_1","claude","new")
        chat.reserve("ws_1","claude","req-2","new task",second)
        self.assertIsNone(threads.claim_terminal("ws_1","claude",thread))
        threads.bind_terminal(thread,"term_ab")
        self.assertEqual(threads.terminal_target("ws_1","claude","term_ab"),native)
        self.assertEqual(threads.terminal_target("ws_1","claude","term_bc"),"")
        with self.assertRaises(chat.Busy):chat.reserve("ws_1","claude","req-3","try",thread)
        threads.reconcile("ws_1",{})
        chat.reserve("ws_1","claude","req-3","try",thread)

    def test_question_delivered_to_same_worker(self):
        async def main():
            ident=threads.add("ws_1","codex","room")
            row,run=chat.reserve("ws_1","codex","req","Q",ident)
            script=self.root/"run.sh"
            script.write_text("""read -r prompt
echo '{"ask":{"ticket":"00000000-0000-4000-8000-000000000001","title":"Choose","detail":"","questions":[{"id":"q","title":"Q","options":[{"value":"yes","label":"Yes"}],"multi":false,"free":false,"secret":false}]}}'
read -r response
case "$response" in *yes*) echo '{"binding":"00000000-0000-4000-8000-000000000002","answer":"continued"}';; *) exit 2;; esac
""")
            with patch.object(chat.projects,"INSTALL",self.root),patch.object(chat.projects,"core"):
                task=asyncio.create_task(chat.execute("ws_1","codex",row,run))
                for _ in range(100):
                    if run in chat.waiting:break
                    await asyncio.sleep(.01)
                card=chat.history("ws_1","codex",0,0,ident)["items"][0]["interaction"]
                data={"ticket":card["ticket"],"skip":False,"answers":{"q":["invalid"]}}
                with self.assertRaises(ValueError):chat.respond("ws_1","codex",ident,data)
                data["answers"]["q"]=["yes"]
                with self.assertRaises(chat.Busy):chat.respond("ws_2","codex",ident,data)
                chat.respond("ws_1","codex",ident,data)
                with self.assertRaises(chat.Busy):chat.respond("ws_1","codex",ident,data)
                await asyncio.wait_for(task,5)
                self.assertEqual(chat.history("ws_1","codex",0,0,ident)["items"][0]["answer"],"continued")
        asyncio.run(main())
