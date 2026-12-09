# Инструкция для ИИ-агентов

## Что это за проект

**MinLauncher** — лаунчер Minecraft для Windows на Tauri 2. Он устанавливает версии игры и Java, загружает библиотеки и ресурсы, собирает команду запуска и управляет процессом Minecraft. React-интерфейс общается с Rust-частью через Tauri IPC. В проект также входят отдельный публичный сайт, Java agent для измерений, Fabric-мод для оптимизации игры и серверные функции Supabase.

## Карта проекта

- `crates/ml-core` — общие типы предметной области, конфигурация, ошибки, пути и правила.
- `crates/ml-storage` — SQLite и JSON-хранилища, репозитории, учётные данные и секреты.
- `crates/ml-minecraft` — манифесты Mojang, версии, загрузки, библиотеки, ресурсы, Java runtime и Fabric.
- `crates/ml-launch` — обнаружение Java, natives, аргументы запуска и надзор за процессом игры.
- `crates/ml-desktop` — Tauri-приложение: состояние, IPC-команды, плагины и сборка desktop-клиента.
- `crates/ml-bench` — бенчмарки и сравнение результатов.
- `apps/ui` — React/TypeScript интерфейс desktop-лаунчера; `src/ipc/client.ts` — типизированный клиент команд, `src/router.tsx` — маршруты.
- `apps/site` — отдельный React/Vite сайт и его HTTP-сервер; это не интерфейс desktop-приложения.
- `packages/visuals` — общие визуальные компоненты и сцены сайта.
- `apps/java/agent` — Java agent, измеряющий запуск и работу игры.
- `apps/java/mod` — Fabric-мод, применяющий игровые оптимизации.
- `supabase/functions` и `supabase/migrations` — серверные функции и схема облачной части.
- `docs` — архитектурный план, протокол и результаты измерений, выпуск и документация аккаунтов.
- `scripts`, `benchmarks` — измерения, сборка/публикация и входные/выходные данные бенчмарков.

## Как устроено взаимодействие

```text
apps/ui ── Tauri IPC ──> crates/ml-desktop ──> ml-core / ml-storage / ml-minecraft / ml-launch
apps/site ──> Supabase Auth и Edge Functions
ml-desktop ──> ml-bench (измерения)
apps/java/agent ──> измерения работающей игры
apps/java/mod ── Fabric Loader ──> оптимизации Minecraft
```

`ml-desktop` связывает части приложения. Команды в `crates/ml-desktop/src/commands` должны переводить запросы IPC в вызовы слоя, которому принадлежит логика, и возвращать сериализуемый результат. Ошибки IPC имеют стабильный код и пользовательское сообщение. При изменении команды проверь её регистрацию в `crates/ml-desktop/src/lib.rs`, типы и вызовы в `apps/ui/src/ipc/`, а также связанные query/mutation.

## Правила работы в этом репозитории

1. Перед правками проверь `git status --short` и относящийся к задаче `git diff`. В рабочей копии могут быть незакоммиченные изменения; не откатывай и не перезаписывай чужую работу.
2. Перед изменением публичного поведения проследи полный путь данных: UI → IPC → команда → доменный crate/хранилище и обратно. Для сайта отдельно проверь вызовы Supabase и соответствующую Edge Function.
3. Держи бизнес-правила в профильных crate или модуле, а IPC-команды — тонкими. Не смешивай сайт (`apps/site`) с desktop UI (`apps/ui`).
4. Сохраняй соглашения существующего кода и актуальные API: прочитай соседнюю реализацию и тесты перед изменением. Не выводи поведение Minecraft/Fabric только из предположений; проверяй фикстуры, корпус и интеграционные проверки.
5. Не записывай токены, пароли и ключи в логи, SQLite, тестовые фикстуры или клиентский код. Секреты аккаунтов обрабатываются через `ml-storage`; публичные Supabase client-значения не являются service-role секретами.
6. Не меняй протокол измерения, критерии сравнения и данные базовой линии без проверки `docs/PROTOCOL.md`, `docs/PLAN.md` и `benchmarks/README.md`.
7. Не добавляй зависимости и не запускай дорогие сетевые E2E-проверки без необходимости. Сначала выбери проверку, относящуюся к изменённой части; команды E2E требуют `MINLAUNCHER_E2E=1`, сети и загрузки игровых данных.

## Основные команды

Запускай команды из корня репозитория, если не указано иное.

### Rust / desktop

```powershell
cargo test --workspace --all-targets
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all -- --check
npm run tauri:dev
npm run tauri:build
```

Для распространяемой desktop-сборки используй Tauri-команду: она включает нужную конфигурацию `custom-protocol`. Инструменты сборки Windows описаны в `docs/RELEASE.md`.

### UI, сайт и общие визуальные компоненты

```powershell
npm ci
npm run typecheck
npm run lint
npm run test:run
npm run site:test
npm run site:build
npm run test:visuals
npm run test:supabase
npm run test:scripts
```

`npm run test:run` запускает тесты desktop UI; сайт, visuals, Supabase-функции и скрипты имеют отдельные команды. Для локальной авторизации сайта смотри `apps/site/.env.example` и `docs/account-auth.md`; не коммить локальные `.env` файлы.

### Java и проверки с реальной игрой

```powershell
Set-Location apps/java
.\gradlew.bat build
Set-Location ../..
$env:MINLAUNCHER_E2E = '1'
cargo test -p ml-desktop --test fabric_end_to_end -- --nocapture
```

Java-модулям нужен JDK 21. Есть и другие сетевые E2E-тесты установки версии и runtime: `install_end_to_end` и `runtime_end_to_end`. Запускай только нужные для изменения.

## Где искать подробности

- `README.md` — обзор продукта, структура, стандартные команды и особенности сборки.
- `docs/PLAN.md` — архитектурный план и требования.
- `docs/PROTOCOL.md` и `docs/RESULTS.md` — методика и результаты измерений.
- `docs/RELEASE.md` — сборка, подписание и выпуск Windows-приложения.
- `docs/account-auth.md`, `docs/minecraft-account-linking.md`, `supabase/README.md` — аккаунты, авторизация и облачные функции.
- `crates/ml-minecraft/tests/corpus/README.md` — корпус документов версий Minecraft.

Если этот файл расходится с кодом или README, проверь актуальную реализацию и исправь документацию в рамках задачи; не считай цифры, версии и состояние рабочей копии постоянными фактами.

