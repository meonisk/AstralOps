import json
from pathlib import Path
import tempfile
import unittest

import accounts


class Accounts(unittest.TestCase):
    def test_share_only_login_refresh_logout(self):
        for client, relative in accounts.FILES.items():
            with self.subTest(client=client), tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp)
                a,b=(root/client/ws/relative for ws in ("ws_a","ws_b"))
                for item in (a,b):item.parent.mkdir(parents=True)
                history=a.parent/"one-private-conversation"
                history.write_text("private")
                accounts.reconcile(root,client)
                a.write_text(json.dumps({"test":"first"}))
                accounts.reconcile(root,client)
                self.assertEqual(b.read_bytes(),a.read_bytes())
                self.assertFalse((b.parent/history.name).exists())
                rotated=b.with_suffix(".tmp")
                rotated.write_text(json.dumps({"test":"renewed"}))
                rotated.replace(b)
                accounts.reconcile(root,client)
                self.assertEqual(a.read_bytes(),b.read_bytes())
                b.unlink()
                accounts.reconcile(root,client)
                self.assertFalse(a.exists())
                self.assertFalse(b.exists())
                self.assertTrue(history.exists())

    def test_old_conflict_and_symlinks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for project in ("ws_a","ws_b"):
                target=root/"codex"/project/".codex/auth.json"
                target.parent.mkdir(parents=True)
                target.write_text(json.dumps({"test":project}))
            with self.assertRaises(ValueError):accounts.reconcile(root,"codex")
            target.unlink()
            target.symlink_to(root/"outside")
            with self.assertRaises(OSError):accounts.reconcile(root,"codex")
            self.assertFalse((root/"outside").exists())
