# MinLauncher

A Minecraft launcher that starts **at least 20 % faster** than the reference
launcher, and optimises the game itself on the way.

The speed promise is not a slogan — it is measured. The metrics are fixed in
advance, the protocol of the measurement is written down, and every result
carries the metadata of the machine it was taken on, so that it can be
reproduced. See [`docs/PLAN.md`](docs/PLAN.md) for the metrics and
[`docs/PROTOCOL.md`](docs/PROTOCOL.md) for the procedure.

---

## What is in here

```
crates/
  ml-core        shared types, the error taxonomy, the path layout, the rules
  ml-storage     SQLite + JSON persistence
  ml-minecraft   Mojang metadata, versions, libraries, assets, the Fabric loader
  ml-launch      JVM discovery, argument construction, process supervision
  ml-desktop     the Tauri shell: IPC commands, state, plugins
  ml-bench       the measurement harness and the comparison protocol
apps/
  site           responsive promotional website (React + Vite)
  ui             React 19 + TypeScript + Vite
  java/
    agent        a `-javaagent` that measures the start-up and the frames
    mod          a Fabric mod that makes the game itself faster
```

## Servers, skins and the look of the launcher

The screen «Серверы» asks every server for its status with the protocol
of the game itself: the latency, the players, the MOTD and the favicon
come from the server, not from a website in between. A server can be
started with one click on versions that declare the quick play in their
own document; an older version starts at its menu instead.

The screen «Скин» is a 64×64 editor with a model made of textured
faces: a click on the model paints the pixel it covers, and the flat
layout is there for the work that needs a steady hand. The skin is
saved with the instance and read by the Fabric module of the launcher,
which changes the skin of the local player only. No resource pack is
written, so the default skin of every other player stays as it was.

The appearance of the interface is chosen from four curated palettes
and two densities; the motion can be cut to the shortest one. The
palettes are part of the stylesheet, so every one of them keeps the
contrast the interface needs.

The settings screen also carries the state of the machine — the Mojang
metadata server, the Java runtime, the installed versions — and the
console of the running game reads the tail of `logs/latest.log` while
it is open.

---

## Public website

The public website lives in `apps/site`; the Tauri launcher UI remains in
`apps/ui`. The site has responsive pages and editorial posts. Supabase handles
email and nickname sign-in, and the download button uses the signed Windows
installer URL from the latest release manifest.

```bash
npm run site:dev
npm run site:build
npm run site:test
npm run site:start
```

For local auth, create `apps/site/.env.local` from `apps/site/.env.example`
and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. In Supabase, allow
new user signups and set the site's public URL. Add
`<site-origin>/auth/callback` to the allowed redirect URLs. The publishable
anon key is intended for browser use; keep service keys in the dashboard.
See [`docs/account-auth.md`](docs/account-auth.md) for the nickname and
password rules.

To deploy on Wispbyte, build with `npm run site:build` and set
`npm run site:start` as the startup command. Set the Supabase variables at
build time and expose the configured `PORT`. Add the public HTTPS origin to
Supabase before enabling sign-in.

The launcher is written in Rust, the interface in TypeScript, and the part
that touches the game is Java: one piece is a Java agent that measures, the
other is a Fabric mod that changes the game.

## The two halves of the speed promise

**The launcher starts faster.** The whole CPU path of a launch fits in about
0.2 ms, so the win cannot come from the computations — it comes from what the
launcher *waits* for: the network, the disk, and the start of the JVM. The
launcher therefore caches the parsed version document, keeps its library store
content-addressed so that a second version reuses what the first one
downloaded, and does not pay for a round trip over IPC that it does not need.

**The game itself runs faster.** The agent measures how long the game took to
start and how it behaves while it runs. The mod changes the game: it turns off
the expensive effects that are on by default, tunes the renderer, and reads its
settings from a file the launcher writes, so the user keeps the last choice
between launches.

## How the promise is checked

The measurement is done by an outside observer. `scripts/measure.ps1` starts
the launcher, waits for its window, watches the mouse for the click on
"Play", waits for the window of the game, and writes down what it saw. It
reads the processes, the windows and the clock — and nothing else. The
launcher does not time itself, because a launcher that announces its own
speed does not measure its speed.

```bash
npm run tauri:build
```

It is `npm run tauri:build` and not `cargo build --release`: the command of
Tauri turns on the feature `custom-protocol`, and without it the binary opens
the address `localhost:1420` in its window instead of the interface that is
built into it — the window is alive, and there is no button in it.

```powershell
# thirty runs, the number the protocol asks for
.\scripts\measure.ps1 -Runs 30 -Scenario 26.3 -GameVersion 26.3 -Out benchmarks\ours.json

# the table M1–M8, with a verdict for every metric
cargo run -p ml-bench --bin report -- --ours benchmarks\ours.json --reference benchmarks\reference.json
```

The report exits with `1` when a target was missed and with `2` when it
could not be built at all, so it can be a gate and not only a page.
`benchmarks\reference.json` is not in the repository — it arrives from
outside, taken by the same procedure, so the recipe above runs only once
that file is in place.

The result of that measurement on this machine is written down in
[`docs/RESULTS.md`](docs/RESULTS.md) — the table M1–M8 with a verdict for
every metric, the metadata of the machine, and what was *not* measured.

The whole procedure — what is measured, when, and where it breaks — is
written down in [`docs/PROTOCOL.md`](docs/PROTOCOL.md). The reference side
of the comparison is a file that arrives from outside and was taken by that
same procedure: the reference launcher is never started, never reconfigured
and never touched.

Two of the eight metrics cannot be seen from outside at all — the length
of an installation and the behaviour of the game — so the launcher measures
those itself and writes them into its own directory, in the same format.
The measurer picks them up from there.

## The gate of the build

The eight metrics need a player, a game and a mouse, so they are not part
of the build. The **CPU path** of a launch is: the benchmarks of `ml-bench`
measure the parsing of a version document, the resolution of its libraries
and the building of the command of the game — the work the launcher does
while the player waits.

```bash
cargo bench -p ml-bench
```

The CI measures the base of the branch on the same runner as the head and
compares the two: a scenario is a regression when its median got more than
10 % slower and the noise of the machine cannot explain it. The numbers go
into the report of the run, and the job fails on a regression. The game
metrics (M5, M6) are not among them — they need a graphics card and a live
game — and the report says so instead of hiding it.

## The Fabric loader, and why it is in the way

To change the game, the launcher puts the Fabric loader in front of it. The
contract of that loader was established by reading the bytecode of
`fabric-loader-0.19.5.jar` with `javap -p -c`, not by reading documentation
that may not match the version in use. The launcher therefore knows exactly
which system properties the loader reads, how it finds the game jar, and where
it looks for the mods.

Two things about that are worth knowing, because both of them break a launch
in a way no unit test can show:

* The loader refuses to start when two jars on the classpath carry the same
  class. The game of 1.21.4 carries ASM 9.6 and the loader carries ASM 9.10.1,
  so the library of the loader has to *replace* the library of the game with
  the same identity, not stand next to it.
* The path of a library is written down in the version document, and reading
  it back from the coordinate alone is not always the same thing: a version of
  two pieces, like `9.6`, reads as a version and an extension. Eight of the
  libraries of 1.21.4 are like that.

There is a test that proves the whole chain against the real game — it
downloads Minecraft, the loader and the mod, builds the command the launcher
builds, and starts the game:

```bash
MINLAUNCHER_E2E=1 cargo test -p ml-desktop --test fabric_end_to_end -- --nocapture
```

It needs the network and a few hundred megabytes, so it does not run by
itself. What it asserts is simple and was not obvious before the game was
actually running:

```
Loading Minecraft 1.21.4 with Fabric Loader 0.19.5
Loading 5 mods:
	- fabricloader 0.19.5
	- java 26
	- minecraft 1.21.4
	- minlaucher-optimisations 0.1.0
```

There is a second one, for the step before that: it installs a real version
of the game from the servers of Mojang — the client jar, the libraries and
every one of the 4039 assets — and checks that the result on the disk is
the layout the launcher and the game expect:

```bash
MINLAUNCHER_E2E=1 cargo test -p ml-desktop --test install_end_to_end -- --nocapture
```

It found a bug that no unit test could have: the address of an asset was
built from the *tail* of its hash, and the server answered 404 to every one
of them. The address of an asset is a two-letter directory and the **whole**
hash, and the store on the disk is laid out the same way — which is what
the game itself reads.

And a third one, for the Java the game needs: it downloads a runtime of
Mojang — every file of it separately, as the manifest of the runtime says —
and checks that the launcher finds the Java it just put on the disk:

```bash
MINLAUNCHER_E2E=1 cargo test -p ml-desktop --test runtime_end_to_end -- --nocapture
```

It found a second bug: the Java of the system was newer than the runtime
Mojang publishes, and the launcher took it. Now the runtime the launcher
downloaded itself comes first — the version document of the game names the
Java it was tested with.

## Building it

The Rust side needs a Rust toolchain; the pinned one is in
`rust-toolchain.toml`.

```bash
cargo build --workspace          # the launcher
cargo test --workspace --all-targets
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all -- --check
```

The interface:

```bash
npm ci
npm run typecheck
npm run lint
npm run format:check
npm run test:run
```

The Java part needs a JDK 21 and Gradle:

```bash
cd apps/java
./gradlew build
```

### A note on the paths of this machine

This project is developed on a machine whose home directory contains Cyrillic
characters, and two tools do not cope with that:

* The resource compiler of Windows — `rc.exe` of the SDK — reads the file it
  was given through the Windows ANSI code page, and the paths of the icon and
  of the manifest are written *into* that file. The build directory is
  therefore moved to an ASCII-only path (`.cargo/config.toml`).
* The Gradle wrapper fails the same way, and the build directory of the Java
  part is moved for the same reason (`apps/java/gradle.properties`).

Neither of these is a property of the project — on a machine with an ASCII
path both lines can go away.

## Tests

| Part | Tests |
|------|-------|
| Rust | 792 |
| Java agent | 25 |
| Java mod | 18 |
| Interface | 164 |
| Site | 28 |
| Shared visuals | 36 |
| Supabase functions | 27 |
| Release scripts | 28 |
| **Total** | **1118** |

The Rust number is what `cargo test --workspace --all-targets` runs — the
same command the CI runs. The interface number is `npm run test:run`; the
site number is `npm run site:test` (its Vitest part plus the
`node --test` part for the static server). The others are the reports of
the test runners of their own parts.

Plus the end-to-end tests against the real game and the real servers of
Mojang, which are switched on by hand.

### The contract over every version

Mojang publishes a new version every now and then, and no two of the
documents are alike: the arguments changed their form in 1.13, the assets
changed their layout in 1.7, and the oldest releases are not the shape of
the newest ones at all. The launcher has to start **every** one of them, and
a few examples do not catch that.

So the whole corpus is in the repository: every one of the **920** documents
Mojang publishes, stripped of the fields the launcher does not read, in
[`crates/ml-minecraft/tests/corpus`](crates/ml-minecraft/tests/corpus). The
test `cargo test -p ml-minecraft --test version_corpus` walks all of them,
and eighteen fixtures pin one per shape the document of a version can take.
The corpus is refreshed by hand:

```bash
cargo run -p ml-minecraft --bin fetch_corpus
```

The test `the_corpus_is_the_one_of_mojang` compares the corpus with the
live documents of Mojang byte for byte; it needs the network and is run by
hand.

The contract does not stop at the shape of the document: `cargo test -p
ml-launch --test corpus_contract` builds the command of **every** one of the
920 versions and asserts that no `${…}` survives it — an unresolved
placeholder reaches the game and breaks the launch in a way that says
nothing about where it came from. It also asserts that every version gets
the game arguments its own document prescribes, and that the game jar is on
the classpath — the 349 documents from before 1.13 name neither, so the
launcher supplies them.

The assets are a contract of their own. The 791 versions from 1.7 on read
the content-addressed store, and the **129** versions before them read an
ordinary tree of files. The launcher decides which by the id of the index
the document names, lays the tree out where the game of that age reads it
from, and points `--assetsDir` at it — the test walks all 920 versions and
asserts that every one of them is pointed at the assets it actually reads.

And every installed version can be played, not only the newest one. The
screen «Играть» offers the installed versions in a list, and a version that
is installed has a button «Играть» in its row on the screen «Версии» —
the launcher starts the version that was picked, and the tests assert which
one reaches the backend.

An installation is thousands of files, so the screen «Загрузки» shows one
row per **task** — the version that is being installed, or the runtime —
and the files of the task are behind a click. Installing 26.3 gives one
row, not four thousand.

A launcher that has nothing installed is not a dead end: the screen «Играть»
offers to install the latest release, and the empty state of the account
points at the field where the name is typed. The time the launcher spent
preparing the launch is shown under the button «Играть» and gathered by
version on the screen «Производительность» — it is the number the promise
of five seconds is about, and it does not disappear when the player changes
the screen.

A launch that waits for a server cannot promise five seconds, so the second
launch of a version of the game does not wait for anybody. The list of the
loaders and the profile of the loader are kept on the disk for a day, and a
version of the game that the project does not know at all is remembered too
— so an old version of the game, which the loader does not support, does not
cost a request on every launch. A network that is down is not an answer and
is not remembered as one: the next launch tries again.

The natives of a version are unpacked once as well. They used to be opened
and read on *every* launch — twenty-one jars of a modern version, thousands
of files between them — only to find out that the files were already there.
The launcher now leaves a marker next to them that says which jars the files
came from, and when the jars are the same and the files are still there, the
jars are not opened at all. On this machine the preparation of a version went
from **212 ms to 3 ms** because of that. The libraries of the loader are
treated the same way: when they are all on the disk, the engine of the
downloads is not even built.

The launcher does not start Java to ask it for its version either. That
answer is written down next to the Java itself, in the file `release`, and
reading it costs **75–323 µs** against the **137–159 ms** of starting the
process. It used to start Java *for every candidate* it looked at, on every
launch, because the version is what decides whether a candidate is new
enough for the game. Now the Java is started only where there is no such
file to read — a Java built by hand, an old distribution.

## Releasing it

The release build needs the MSVC toolchain, the Windows SDK and the "Desktop
development with C++" workload of Visual Studio; `rust-toolchain.toml` pins
the toolchain, and [`docs/RELEASE.md`](docs/RELEASE.md) describes the whole
procedure — the environment, the installer, the signing of the update and the
check that the installed application works on a clean machine.

```bash
npm run tauri:build
```

## The plan

[`docs/PLAN.md`](docs/PLAN.md) holds the metrics, the architecture, the
phases, and the record of what was checked against the real data — including
the things that turned out to be wrong and had to be fixed.
