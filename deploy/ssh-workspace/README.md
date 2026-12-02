# Изолированный SSH-проект

Codex и Claude Code запускаются на VPS штатными средствами AstralOps. Antigravity CLI на том же VPS получает семь удалённых инструментов через MCP. Его диалог и история остаются в Antigravity. Внешний MCP-клиент сохраняет собственные локальные инструменты и настройки разрешений. Изоляция ниже действует на операции, отправленные удалённому SSH-пользователю.

## На удалённом компьютере

Из этого каталога на машине с Linux-контейнерами и Docker Compose выполните:

~~~sh
export ASTRALOPS_AUTHORIZED_KEYS=/absolute/path/to/agent.pub
docker compose up -d --build
docker compose exec workspace ssh-keygen -lf /keys/host.pub
~~~

Файл содержит публичный SSH-ключ клиента на VPS. Последняя команда печатает отпечаток ключа сервера для проверки при первом входе. Адрес SSH на удалённом компьютере — 127.0.0.1:2222. Отдельный TCP-шлюз передаёт соединение в контейнер. Контейнер сборки находится во внутренней сети Docker. Зависимости устанавливайте при сборке образа или загружайте по SSH. Git, ripgrep, make и компиляторы C/C++ входят в образ.

Исходники и домашний каталог пользователя agent хранятся в именованных томах. После первого подключения скопируйте проект с VPS командой `scp -r ./my-project/. astral-workspace:/workspace/`. Для остановки с сохранением данных используйте `docker compose down`. Для каждого отдельного проекта используйте свой Compose project name, порт и SSH-ключ.

Для одного выделенного NVIDIA GPU при установленном NVIDIA Container Toolkit:

~~~sh
export ASTRALOPS_GPU_ID=0
docker compose -f compose.yaml -f compose.gpu.yaml up -d --build
docker compose exec -u agent workspace nvidia-smi -L
~~~

CUDA-компилятор и библиотеки проекта при необходимости добавляются в образ.

## На главном VPS

Добавьте в SSH-конфигурацию пользователя, который запускает AstralOps:

~~~sshconfig
Host astral-workspace
    HostName 127.0.0.1
    HostKeyAlias astral-workspace
    Port 2222
    User agent
    IdentityFile ~/.ssh/astral-workspace
    IdentitiesOnly yes
    ProxyJump workspace-jump
~~~

Замените `workspace-jump` на SSH-алиас удалённого компьютера. Для этой учётной записи достаточно TCP-forward к 127.0.0.1:2222. Для контейнера на той же машине строку ProxyJump уберите. Выполните `ssh astral-workspace id` и сверьте отпечаток сервера. В AstralOps создайте SSH workspace с endpoint `astral-workspace`, портом 2222 и каталогом `/workspace`. Нажмите Connect. Теперь можно открыть терминал и начать сеанс Codex или Claude Code.

Для запуска всех трёх CLI с изоляцией реквизитов SSH на VPS используйте [контейнер CLI и сокет проекта](../private-cli/README.md). ID проекта доступен в Desktop по кнопке **Copy project ID**. Следующий вариант рассчитан на доверенный локальный процесс с правами пользователя демона.

## Antigravity CLI

Соберите MCP-помощник из корня форка на VPS и оставьте демон AstralOps запущенным под тем же пользователем:

~~~sh
mkdir -p "$HOME/.local/bin"
go build -o "$HOME/.local/bin/astralopsd" ./daemon
~~~

Узнать ID созданного SSH workspace можно через локальный API. Команда выводит только имена и идентификаторы:

~~~sh
python3 - <<'PY'
import json, os, pathlib, urllib.request
home = pathlib.Path(os.environ.get("ASTRALOPS_HOME", pathlib.Path.home() / ".AstralOps"))
runtime = json.loads((home / "runtime/daemon.json").read_text())
req = urllib.request.Request(f"http://127.0.0.1:{runtime['port']}/v1/workspaces",
                             headers={"Authorization": "Bearer " + runtime["token"]})
for ws in json.load(urllib.request.urlopen(req)):
    if ws["target"] == "ssh":
        print(ws["name"], ws["id"])
PY
~~~

В каталоге на VPS, откуда запускаете `agy`, добавьте сервер в `.agents/mcp_config.json`. Подставьте абсолютный путь и полученный ID:

~~~json
{
  "mcpServers": {
    "astralops_remote": {
      "command": "/home/USER/.local/bin/astralopsd",
      "args": ["workspace-mcp", "ws_YOUR_ID"]
    }
  }
}
~~~

Если демон использует нестандартный ASTRALOPS_HOME, передайте этот же путь помощнику через поле env. Выполните `agy mcp list`, откройте `agy` и попросите выполнить `pwd && id` инструментом `astralops_remote/bash`. Ожидается /workspace и пользователь agent. Через тот же сервер доступны read, write, edit, multiedit, glob и grep. После перезапуска демона перезапустите MCP-сервер в клиенте для чтения нового токена. [Настройка MCP в Antigravity](https://antigravity.google/docs/mcp?tab=cli)
