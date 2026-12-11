# VibeChecker

**A live, interactive map of your codebase for supervising AI-written code.**

When an AI writes most of your code, reading every diff stops scaling. VibeChecker draws the structure your code *actually* has, not the one it should have, and keeps it current as files change. You can zoom from features to layers to types to functions, follow what really happens inside a function, and see at a glance where the architecture breaks.

It is also meant for reviewing someone else's code: open a teammate's project and spot god classes, dependency cycles, views talking straight to the network, and tangled webs without reading a line.

> **Status: design phase.** Nothing is usable yet. The approved design lives in [`docs/superpowers/specs/2026-12-11-vibechecker-design.md`](docs/superpowers/specs/2026-12-11-vibechecker-design.md) (in Spanish), with UI sketches in [`docs/superpowers/specs/bocetos/`](docs/superpowers/specs/bocetos/).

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

## Planned usage

```bash
npx vibechecker
```

Run it in a project folder and the map opens in your browser. Everything runs locally: the server listens on `localhost` only, and no code leaves your machine.

A [Claude Code](https://claude.com/claude-code) plugin in this same repository will open the map next to the chat, and let Claude check the map for new violations and cycles before it says it is done.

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
