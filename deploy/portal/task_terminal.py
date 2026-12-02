"""Interactive PTY for a request already pending in a private CLI process."""
import getpass
import json
from pathlib import Path
import socket
import sys
import time

SOCKET = Path("/run/astralops-portal/task-input.sock")


def display(value):
    # Untrusted project/model content is text, never terminal control sequences.
    return "".join(c if c.isprintable() or c=="\n" else " " for c in str(value))


class Skip(Exception):
    pass


def read(label, hidden=False):
    line = getpass.getpass(label) if hidden and sys.stdin.isatty() else input(label)
    if line == "/back":
        raise EOFError
    if line == "/skip":
        raise Skip
    return line


def fields(card):
    values = {}
    for q in card["questions"]:
        print(display(q["title"]))
        for index,opt in enumerate(q["options"],1):
            print(f'  {index}. {display(opt["label"])}',display(opt.get("description","")))
        while True:
            value = read("Ответ: ", q.get("secret",False))
            if q["options"]:
                parts = value.split(",") if q["multi"] else [value]
                try:
                    indices=[int(p.strip()) for p in parts]
                    if any(i<1 or i>len(q["options"]) for i in indices):raise ValueError
                    values[q["id"]]=[q["options"][i-1]["value"] for i in indices]
                    break
                except ValueError:
                    if not q["free"]:
                        print("Введите номер варианта." if not q["multi"] else "Введите номера через запятую.")
                        continue
            if value:
                values[q["id"]]=[value]
                break
    return values


def local_schema(value):
    if isinstance(value,list):return all(map(local_schema,value))
    if not isinstance(value,dict):return True
    return all((name not in ("$ref","$dynamicRef","$recursiveRef") or isinstance(v,str) and v.startswith("#"))
               and local_schema(v) for name,v in value.items())


def form_content(form):
    if form["mode"]=="url":
        print(display(form["url"]))
        while read("После выполнения действия по ссылке введите 1: ")!="1":pass
        return {}
    import jsonschema
    schema=form["schema"]
    if not local_schema(schema):
        raise ValueError("Форма с внешней схемой недоступна для локальной проверки.")
    validator=jsonschema.validators.validator_for(schema)
    try:
        validator.check_schema(schema)
    except jsonschema.exceptions.SchemaError:
        raise ValueError("CLI прислал неподдерживаемую схему формы.") from None
    fields_only=isinstance(schema,dict) and bool(schema.get("properties")) and not any(k in schema for k in ("oneOf","anyOf","allOf","$ref"))
    while True:
        if fields_only:
            value={}
            for key,prop in schema["properties"].items():
                label=prop.get("title",key) if isinstance(prop,dict) else key
                print(display(label),"(обязательно)" if key in schema.get("required",[]) else "(Enter — пропустить)")
                if isinstance(prop,dict) and prop.get("description"):print(display(prop["description"]))
                if isinstance(prop,dict) and prop.get("enum"):
                    print(display(json.dumps(prop["enum"],ensure_ascii=False)))
                while True:
                    kind=prop.get("type") if isinstance(prop,dict) else None
                    raw=read("Текст: " if kind=="string" else "Значение JSON: ",True)
                    if not raw and key not in schema.get("required",[]):break
                    try:value[key]=raw if kind=="string" else json.loads(raw)
                    except ValueError:
                        print("Введите корректное значение JSON.")
                        continue
                    break
        else:
            print(display(json.dumps(schema,ensure_ascii=False,indent=2)))
            try:value=json.loads(read("Ответ одним объектом JSON: ",True))
            except ValueError:
                print("Введите корректный объект JSON.")
                continue
        if isinstance(value,dict) and validator(schema).is_valid(value):return value
        print("Ответ не соответствует схеме. Проверьте типы, обязательные поля и доступные значения.")


def exchange(term,run,reply=None):
    packet={"term":term,"run":run}
    if reply is not None:packet["reply"]=reply
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(8)
        sock.connect(str(SOCKET))
        sock.sendall(json.dumps(packet,ensure_ascii=False).encode()+b"\n")
        with sock.makefile("rb") as stream:
            return json.loads(stream.readline(256*1024))


def console(term,run):
    print("Терминал текущей задачи\n/back — вернуться без ответа · /skip — пропустить запрос",flush=True)
    idle=False
    while True:
        state=exchange(term,run)
        if state.get("end"):
            print(display(state["end"]),flush=True)
            return
        if state.get("error"):
            print(display(state["error"]));return
        card=state.get("card")
        if not card:
            if not idle:print("Агент выполняет задачу. Можно вернуться в чат.",flush=True)
            idle=True
            time.sleep(.8)
            continue
        idle=False
        print("\n"+display(card["title"]),flush=True)
        if card.get("detail"):print(display(card["detail"]))
        answer={"ticket":card["ticket"],"answers":{},"skip":False}
        try:
            if card.get("form"):answer["content"]=form_content(card["form"])
            else:answer["answers"]=fields(card)
        except Skip:
            answer["skip"]=True
        except (ValueError,RecursionError) as exc:
            print(display(exc));print("Можно вернуться в чат или ввести /skip для отказа.")
            try:
                read("Enter — вернуться: ")
                return
            except Skip:
                answer["skip"]=True
        sent=exchange(term,run,answer)
        if sent.get("accepted"):print("Ответ передан текущей задаче.",flush=True)
        elif sent.get("end"):
            print(display(sent["end"]));return
        else:print(display(sent.get("error","Запрос уже закрыт.")))


if __name__=="__main__":
    try:console(*sys.argv[1:3])
    except (KeyboardInterrupt,EOFError):
        print("\nТерминал ответа закрыт. Задача остаётся в чате.")
    except (OSError,ValueError):
        print("Связь с задачей прервана. Откройте чат, чтобы проверить её состояние.")
