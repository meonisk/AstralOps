"""Regression cases for merging persistent notifications with the file cache."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import changes
import observe


class ObserverTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = patch.object(changes, "ROOT", Path(tmp.name))
        root.start()
        self.addCleanup(root.stop)
        self.wid = "ws_test"
        self.path = "/workspace/sample.txt"
        self.db = changes.connection(self.wid)
        self.addCleanup(self.db.close)
        observe.tables(self.db)

    def send(self, sequence, kind, text):
        data = {"stamp": "2026-01-02T03:04:05Z", "cursor": sequence,
                "rows": [{"path":"sample.txt", "kind":kind, "file":{"text":text}}]}
        with self.db:
            observe.ingest(self.db, data)

    def test_seed_diff_replay_and_delete(self):
        observe.seed(self.wid, {self.path:"one\n"})
        self.send("1","edit","two\n")
        self.send("1","edit","two\n")
        self.send("2","delete",None)
        rows = changes.read(self.wid,file=self.path)["items"]
        self.assertEqual(["delete","edit"],[r["kind"] for r in rows])
        self.assertIn("-two\n",changes.read(self.wid,key=rows[0]["id"])["patch"])
        self.assertIn("-one\n+two\n",changes.read(self.wid,key=rows[1]["id"])["patch"])
        self.assertEqual([],changes.read(self.wid,file="/workspace/other")["items"])

    def test_first_edit_has_unknown_baseline(self):
        self.send("1","edit","one")
        row = changes.read(self.wid)["items"][0]
        self.assertEqual("filesystem",row["agent"])
        self.assertIn("Предыдущая версия",changes.read(self.wid,key=row["id"])["patch"])
