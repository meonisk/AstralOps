from contextlib import ExitStack
import base64
import hashlib
import hmac
import os
import re
import struct
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import bcrypt
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
import signin


def totp(seed, counter):
    h = hmac.new(base64.b32decode(seed), struct.pack(">Q", counter), hashlib.sha1).digest()
    n = int.from_bytes(h[h[-1] % 16:][:4],"big") & 0x7fffffff
    return f"{n % 1000000:06}"


class SignIn(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        stack = ExitStack()
        self.addCleanup(stack.close)
        for key,value in {"STATE":Path(tmp.name)/"auth","BOOT":Path(tmp.name)/"bootstrap","sessions":{},"pending":{},"attempts":signin.collections.OrderedDict()}.items():
            stack.enter_context(patch.object(signin,key,value))
        stack.enter_context(patch.dict(os.environ, {"ASTRALOPS_PUBLIC_HOST":"example.test","ASTRALOPS_PASSWORD_HASH":bcrypt.hashpw(b"abc",bcrypt.gensalt(4)).decode()}))
        signin.BOOT.write_text(hashlib.sha256(b"setup").hexdigest())
        app=web.Application()
        app.router.add_post("/login",signin.login)
        app.router.add_post("/enroll",signin.enroll)
        self.client=TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def test_remembered_session_survives_memory_reset_and_logout_revokes(self):
        r=signin.finish_login(web.Response(),remember=True)
        sid=r.cookies[signin.COOKIE].value
        signin.sessions.clear()
        self.assertTrue(signin.signed_in(sid))
        self.assertFalse(signin.signed_in(sid+"x"))
        signin.forget(sid)
        self.assertFalse(signin.signed_in(sid))

    async def test_login_retry_and_independent_peers(self):
        for _ in range(12):
            r=await self.client.post("/login",data={"user":"admin","password":"wrong"})
            self.assertEqual(r.status,401)
            self.assertIn("<form",await r.text())
        r=await self.client.post("/login",data={"user":"admin","password":"wrong"})
        self.assertEqual(r.status,429)
        self.assertIn("Retry-After",r.headers)
        r=await self.client.post("/login",headers={"X-AstralOps-Peer":"other"},data={"user":"admin","password":"abc","setup":"setup"})
        self.assertEqual(r.status,200)
        self.assertNotIn(signin.COOKIE,r.cookies)

    async def test_enrollment_replay_and_recovery(self):
        r=await self.client.post("/login",data={"user":"admin","password":"abc","setup":"incorrect"})
        self.assertEqual(r.status,401)
        r=await self.client.post("/login",data={"user":"admin","password":"abc","setup":"setup"})
        seed=re.search(r"<code>([A-Z2-7]+)</code>",await r.text())[1]
        ticket=r.cookies["__Host-astral-enroll"].value
        code=totp(seed,int(time.time())//30)
        r=await self.client.post("/enroll",headers={"Cookie":"__Host-astral-enroll="+ticket},data={"code":code})
        self.assertIn(signin.COOKIE,r.cookies)
        recovery=re.search("<pre>([0-9a-f]{16})",await r.text())[1]
        for credential,want in [(code,401),(recovery,303),(recovery,401)]:
            r=await self.client.post("/login",data={"user":"admin","password":"abc","code":credential},allow_redirects=False)
            self.assertEqual(r.status,want)

if __name__ == "__main__":
    unittest.main()
