# Сборка портативного выпуска

Сборочная машина — Windows x64 с Rust MSVC, Node.js, Python с Tk, Docker в режиме Linux и GitHub CLI. Используйте пустой каталог сборки вне репозитория. В примерах ниже $stage обозначает абсолютный путь к нему. Создайте внутри каталоги payload, out и licenses.

1. В корне выполните `npm ci`, `npm run check -w apps/desktop` и `npm exec -w apps/desktop -- vite build`.
2. Очистите переменную `ASTRALOPS_DESKTOP_URL`. Для публичной сборки Rust укажите `--remap-path-prefix` для каталога профиля и корня checkout в RUSTFLAGS. Выполните `cargo build --workspace --locked --release --manifest-path apps/vps-tauri/Cargo.toml`. Скопируйте astralops-vps.exe в out/AstralOps-VPS.exe и astralops-folder.exe в payload/AstralOps-Folder.exe.
3. В Linux-контейнере golang:1.26-bookworm смонтируйте репозиторий в /src, payload — в /out. В /src с CGO_ENABLED=0 выполните `go build -trimpath -buildvcs=false -o /out/astralopsd ./daemon` и аналогичную команду для /out/proxy-agent и ./proxy-agent.
4. Загрузите из релиза caddyserver/caddy v2.11.9 архив linux_amd64 и опубликованные checksums. Проверьте SHA-512 архива, извлеките caddy в payload, LICENSE — в licenses/caddy.
5. В отдельном окружении Python установите paramiko==5.1.0 и pyinstaller==6.22.3. Соберите мастер командой `python -m PyInstaller --clean --onefile --windowed --name AstralOps-Setup --specpath "$stage" --workpath "$stage/py-build" --distpath "$stage/out" deploy/portable/setup.py`. Поместите лицензии Python и зависимостей в licenses.
6. Выполните `python deploy/portable/package.py "$stage"`. Скрипт собирает ZIP из перечисленных файлов, добавляет публичные ключи хостов GitHub и формирует Linux-комплект. Проверьте ZIP, распакованное содержимое и историю Git на секреты. Опубликуйте ZIP и SHA-256 только после проверки установки.
