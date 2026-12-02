"""Read the project profile using the vendor CLI inside the same private container."""
import asyncio
import json
import os
import signal
import time
import uuid
from collections import OrderedDict

import chat
import projects
import threads

slots=asyncio.Semaphore(3)
cache=OrderedDict()
locks={}
account_status={}


async def fetch(ws,client,ident=""):
    key=(ws,client,ident)
    if key in cache and time.monotonic()-cache[key][0]<8:
        return cache[key][1]
    if key in locks:return await asyncio.shield(locks[key])
    async def perform():
        async with slots:
            target=await asyncio.to_thread(threads.get,ws,client,ident) if ident else None
            if target and not target["native"]:return ""
            run=uuid.uuid4().hex
            proc=await asyncio.create_subprocess_exec("bash",str(projects.INSTALL/"run.sh"),client,ws,target["native"] if target else "",
                env=chat.native_env("read" if ident else "list",run),start_new_session=True,
                stdin=asyncio.subprocess.DEVNULL,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL)
            try:
                (out,cut),rc=await asyncio.wait_for(asyncio.gather(chat.read_output(proc.stdout,16*1024*1024),proc.wait()),30)
                if client=="codex" and not ident:account_status.pop(ws,None)
                if cut:return "Переписка CLI слишком большая для синхронизации за один запрос."
                data=json.loads(out)
                if rc:
                    return ("Для синхронизации войдите в аккаунт агента через отдельный терминал." if data.get("error")=="login_required"
                            else "Сейчас CLI не может прочитать переписку. Повторите синхронизацию.")
                if ident:
                    await asyncio.to_thread(threads.import_turns,ws,client,ident,target["native"],data["turns"])
                else:
                    threads.remember_catalog(ws,client,data.get("catalog"))
                    if client=="codex":
                        value=data.get("accountStatus","unknown")
                        account_status[ws]=value if value in ("chatgpt","api_key","signed_in","signed_out") else "unknown"
                    await asyncio.to_thread(threads.discover,ws,client,data["threads"])
                return "Показаны первые 500 сессий CLI." if data.get("limited") else ""
            except (ValueError,KeyError,asyncio.TimeoutError):
                return "Не удалось получить историю CLI. Сохранённые сообщения доступны."
            finally:
                if proc.returncode is None:
                    await chat.remove_container(run)
                    if proc.returncode is None:
                        try:os.killpg(proc.pid,signal.SIGTERM)
                        except ProcessLookupError:pass
                    await proc.wait()
    task=asyncio.create_task(perform())
    locks[key]=task
    def finished(task):
        locks.pop(key,None)
        if not task.cancelled() and task.exception() is None:
            cache[key]=(time.monotonic(),task.result())
            if len(cache)>256:cache.popitem(last=False)
    task.add_done_callback(finished)
    return await asyncio.shield(task)
