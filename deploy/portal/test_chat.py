import asyncio
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import changes
import chat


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

    def test_retry_busy_recovery_and_context(self):
        row,run=chat.reserve("ws_1","codex","first","task")
        self.assertEqual(chat.reserve("ws_1","codex","first","task"),(row,None))
        with self.assertRaises(chat.Busy):
            chat.reserve("ws_1","agy","second","other")
        with self.assertRaises(ValueError):
            chat.reserve("ws_1","claude","first","other")
        self.assertEqual(chat.initialize(),[run])
        chat.finish(run,"done","","old answer")
        follow,_=chat.reserve("ws_1","codex","next","follow up")
        self.assertIn(b"old answer",chat.instructions("ws_1","codex",follow))
        self.assertFalse(chat.history("ws_1","agy",0,0)["items"])
        self.assertFalse(chat.history("ws_2","codex",0,0)["items"])
        self.assertEqual([i["id"] for i in chat.history("ws_1","codex",row,0)["items"]],[follow])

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
                ('cat >/dev/null; echo actual-answer',"done",""),
                ('echo "authentication required private-diagnostic" >&2; exit 1',"failed","login_required"),
                ('echo private-diagnostic >&2; exit 2',"failed","agent_failed")]):
                script.write_text(body)
                row,key=chat.reserve("ws_1","agy",str(idx),"hello")
                with patch.object(chat.projects,"INSTALL",self.root),patch.object(chat.projects,"core"):
                    await chat.execute("ws_1","agy",row,key)
                t=chat.history("ws_1","agy",row-1,0)["items"][0]
                self.assertEqual((t["status"],t["code"]),(status,code))
                self.assertNotIn("private-diagnostic",t["answer"])
                if status=="done": self.assertEqual(t["answer"],"actual-answer")
        asyncio.run(run())
