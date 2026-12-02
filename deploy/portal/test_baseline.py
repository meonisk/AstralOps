import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import baseline
import changes
import observe


class BaselineTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for obj, attr, value in [(changes,"ROOT",Path(tmp.name)),(baseline.projects,"INSTALL",Path(__file__).parent)]:
            p = patch.object(obj,attr,value)
            p.start()
            self.addCleanup(p.stop)
        self.ws = {"id":"ws_scan","ssh":{"endpoint":"pc-test","remote_cwd":"/workspace"}}
        self.addCleanup(baseline.directory_marks.cache_clear)

    def test_resume_and_first_unopened_edit(self):
        pages = [
            b'{"pages":[{"path":"","dirs":["src"],"after":null}],"omitted":2,"files":{}}',
            b'{"pages":[{"path":"src","dirs":[],"after":null}],"omitted":0,"files":{"src/a.txt":"before"}}',
        ]
        with patch.object(baseline.projects,"run",side_effect=pages):
            self.assertTrue(baseline.scan_page(self.ws))
            self.assertFalse(baseline.scan_page(self.ws))
            self.assertFalse(baseline.scan_page(self.ws))
        db = changes.connection(self.ws["id"])
        self.addCleanup(db.close)
        self.assertEqual([],changes.read(self.ws["id"])["items"])
        with db:
            observe.ingest(db,{"stamp":"2026-01-02T00:00:00Z","cursor":"1",
                               "rows":[{"path":"src/a.txt","kind":"edit","file":{"text":"after"}}]})
        row = changes.read(self.ws["id"],file="/workspace/src/a.txt")["items"][0]
        self.assertIn("-before",changes.read(self.ws["id"],key=row["id"])["patch"])
        with patch.object(baseline.devices,"mode_for",return_value="folder"):
            state = baseline.status(self.ws,"")
            self.assertEqual(("ready",1,2),tuple(state["cache"][k] for k in ("state","files","omitted")))
            self.assertEqual("dir",state["entries"]["src"]["kind"])
            self.assertEqual("edit",baseline.status(self.ws,"src")["entries"]["a.txt"]["kind"])
            with db:
                observe.ingest(db,{"stamp":"2026-01-02T01:00:00Z","cursor":"2",
                                   "rows":[{"path":"src/a.txt","kind":"delete"}]})
            state=baseline.status(self.ws,"src")
            self.assertEqual("delete",state["entries"]["a.txt"]["kind"])
            self.assertEqual(0,state["cache"]["bytes"])
