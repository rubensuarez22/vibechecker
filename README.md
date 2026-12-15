# VibeChecker

**A live, interactive map of your codebase for supervising AI-written code.**

When an AI writes most of your code, reading every diff stops scaling. VibeChecker draws the structure your code *actually* has, not the one it should have, and keeps it current as files change. You can zoom from features to layers to types to functions, follow what really happens inside a function, and see at a glance where the architecture breaks.

It is also meant for reviewing someone else's code: open a teammate's project and spot god classes, dependency cycles, views talking straight to the network, and tangled webs without reading a line.

> **Status: stage 1 (Swift).** The structure map for Swift projects works: fast and exact layers, live updates, layer violations, cycles and code health. See [Usage](#usage). The design lives in [`docs/superpowers/specs/2026-12-11-vibechecker-design.md`](docs/superpowers/specs/2026-12-11-vibechecker-design.md) (in Spanish), with UI sketches in [`docs/superpowers/specs/bocetos/`](docs/superpowers/specs/bocetos/).

## What it will do

- **Structure view.** One zoomable canvas: features → layers → types → functions and properties. It shows dependencies, conformances, inheritance and instantiation. Layer violations are drawn in red, cycles are highlighted, and what changed in the current session pulses.
- **Flow view.** Double-click a function to see its steps in order: branches, loops, `await` points, what can throw, and where it returns. On one side are its callers. On the other, each call through a protocol or interface is resolved to the implementation it really reaches.
- **Inspector.** Health and connections for whatever is selected, with a link that opens the file at the exact line in Xcode or your editor.
- **Code health.** Size, cyclomatic complexity, fan-in and fan-out, cycles, layer violations, test coverage and the CRAP score (complex code with little test coverage = risky code).
- **Guessed, then corrected.** For any project, VibeChecker guesses the layers and grouping and marks them as guessed. You correct them once, and the correction is saved in `.vibechecker.json`, which you can commit to share with your team.

## Accuracy first

A map you can't trust is worse than no map. Every arrow and every metric says how sure it is:

| Arrow | Source | Drawn as |
|---|---|---|
| Confirmed | Compiler index | Solid line |
| Probable | Syntax analysis, single candidate | Dashed line |
| Ambiguous | Syntax analysis, several candidates | Distinct style, candidates on click |

A metric that was never measured shows **no data**, never "healthy". A metric measured before the code changed shows **out of date**. The map always shows how much of it is confirmed.

Under the hood there are two layers. A **fast layer** ([tree-sitter](https://tree-sitter.github.io/)) updates in under a second when you save. An **exact layer** (compiler indexes) confirms or corrects it in the background, and when it is current it always wins.

## Languages and platforms

| Language | Fast layer | Exact layer | Platforms |
|---|---|---|---|
| Swift | tree-sitter | Xcode's index store | macOS |
| TypeScript | tree-sitter | scip-typescript | macOS, Windows |
| Python | tree-sitter | scip-python | macOS, Windows |
| Rust | tree-sitter | rust-analyzer | macOS, Windows |
| Kotlin | tree-sitter | scip-java | macOS, Windows |

VibeChecker never runs a project's build (Gradle, cargo, Python environments) without your permission for that project.

## Usage

### Requirements

- Node.js 22 or newer.
- For the exact layer: macOS with Xcode (or a Swift toolchain), and the bundled index helper built once (see below). Without it, the map still works with the fast layer and says why the exact layer is off.

### Run it

VibeChecker is not published to npm yet. From a clone of this repository:

```bash
npm install
npm run build
# optional, macOS only: build the index helper for the exact layer
(cd swift-helper && swift build -c release)

node dist/cli.js /path/to/MiApp
node dist/cli.js /path/to/MiApp --port 4321 --no-open

# or, to have a `vibechecker` command everywhere:
npm link
vibechecker /path/to/MiApp
```

Don't use `npx vibechecker` here: outside this clone, npx would look the name up in the npm registry and could download and run a different package with the same name.

`vibechecker [dir] [--port N | --port=N] [--no-open]`: `dir` defaults to the current folder, `--port` picks the port (a free one by default) and `--no-open` prints the URL instead of opening the browser. Stop it with Ctrl-C.

VibeChecker never builds your project. The exact layer reads the index that Xcode (or `swift build`) already wrote, so build in Xcode as usual and the map catches up.

### What stage 1 does

- **Swift only.** Files inside an Xcode target or SwiftPM target are mapped; `Package.swift`, `Pods/`, `.build/`, `DerivedData/` and scripts are left out. Test, debug-only (`#if DEBUG`) and other-target code is hidden by default and can be shown from the top bar.
- **Fast layer + exact layer.** tree-sitter draws the map in seconds; Xcode's index store confirms or corrects it in the background. Arrows are solid (confirmed), dashed (probable) or dotted with "?" (ambiguous). A file edited after it was indexed goes back to probable/ambiguous with "esperando confirmación" (awaiting confirmation) until the index catches up, and the top bar shows how much of the map is confirmed.
- **Structure view.** Groups (features or folders), layers, types and members, with dependencies, conformances, inheritance and instantiation.
- **Layer violations, cycles and health.** Layers are guessed from paths and marked as guessed until you confirm them. Each node shows size, cyclomatic complexity, fan-in/fan-out and a health state that is never shown by color alone: ● healthy, ▲ warning, ✕ risk, ◌ no data, ⧖ out of date.
- **Live session.** Saved files update the map in under a second; what changed since the session started is highlighted, deleted code stays as a ghost, and switching git branches is detected.
- **Inspector** with metrics, connections and an "open in editor" link (Xcode, VS Code or Cursor) at the exact line.

### Privacy

Everything runs on your machine. The server listens on `127.0.0.1` only, and every request needs the random key in the URL it prints (anything without it gets 403). No code or data is sent anywhere, and the fonts are bundled locally (no CDN).

### Configuration: `.vibechecker.json`

Optional, at the root of the analyzed project. Assigning a folder to a layer from the UI writes it for you; commit it to share it with your team.

```json
{
  "version": 1,
  "layers": [
    { "id": "presentation", "name": "Presentation", "paths": ["MiApp/Checkout/Presentation/**"], "confirmed": true },
    { "id": "domain", "name": "Domain", "paths": ["MiApp/Checkout/Domain/**"], "confirmed": true },
    { "id": "data", "name": "Data", "paths": [], "confirmed": false },
    { "id": "app", "name": "App", "paths": [], "confirmed": false }
  ],
  "allow": { "presentation": ["domain"], "data": ["domain"], "domain": [], "app": ["*"] },
  "grouping": { "mode": "auto" },
  "thresholds": { "complexity": [10, 20], "functionLines": [40, 80], "typeLines": [300, 600], "crap": [15, 30] },
  "editor": "xed",
  "maxAmbiguousCandidates": 5
}
```

| Key | Meaning |
|---|---|
| `layers` | Layer ids, names and path globs. `confirmed: false` means "guessed". |
| `allow` | Which layers each layer may depend on (`*` = any). Anything else is a violation. |
| `grouping.mode` | `auto`, `feature`, `layer` or `folders`. |
| `thresholds` | `[warning, risk]` limits for complexity, lines per function, lines per type and CRAP (no CRAP data yet in stage 1). |
| `editor` | Optional: `xed`, `code` or `cursor` for "open in editor". |
| `maxAmbiguousCandidates` | A call with more possible targets than this (default 5) is not drawn; it is listed as unresolved instead. |

When several layer globs match a file, the most specific one wins: the glob with the longest literal prefix before its first wildcard (`*`, `?`, `[`, `{`, …). On a tie, the layer listed first wins. So `Sources/App/Presentation/Checkout/**` in `domain` overrides `Sources/App/Presentation/**` in `presentation` for the files under `Checkout/`, while the rest of `Presentation/` stays in `presentation`.

If the file is invalid, VibeChecker warns, uses the defaults and does not overwrite it.

### Development

```bash
npm test          # vitest
npm run bench     # performance gate on a generated ~800-file / 64 000-line SwiftPM project
```

`npm run bench` prints `open`, `patch` (median of several edits), `exact-merge-max-block` and `snapshot-serve-max-block`. It exits with 1 if the first map takes over 5 s, a save takes more than 1 s to reach the map, the exact layer blocks the event loop for more than 50 ms, or serving `GET /api/snapshot` blocks it for more than 50 ms. It generates its project in `bench/.work/` (git-ignored) and, on macOS, builds it once with `swift build` to get a real index. Without macOS or without `swift`, `exact-merge-max-block` is `n/a` and does not fail. On macOS with `swift`, a value that cannot be measured (index helper not built, `swift build` failed, nothing indexed) is `n/a (…)` and fails.

A [Claude Code](https://claude.com/claude-code) plugin in this same repository will later open the map next to the chat, and let Claude check the map for new violations and cycles before it says it is done.

## Roadmap

1. Swift: structure view, inspector, layer rules, live updates.
2. A Clean Architecture / MVVM-C rule pack for Swift.
3. Flow view, plus coverage and CRAP.
4. TypeScript, Python, Rust and Kotlin, and Windows support.
5. Claude Code plugin.
6. Mutation testing.

## Inspiration

Uncle Bob's [uml-viewer](https://github.com/unclebob/uml-viewer) is a module diagram that highlights dependency cycles, paints dependency-rule violations red, and colors modules by CRAP and mutation score. It is built for Clojure. VibeChecker takes the same idea to Swift, Kotlin, Python, TypeScript and Rust, adds a live view and a function-level flow view, and is explicit about what it knows versus what it guesses.

## License

MIT — see [LICENSE](LICENSE).
