# Indexing JavaScript and TypeScript for Canopy

Use the TypeScript Compiler API for Canopy’s first source indexer. It is already a Canopy development dependency, resolves modules using the target project’s compiler settings, and exposes the AST for class and function extraction. Its emitter also identifies imports and re-exports that survive type erasure, including empty imports retained by `verbatimModuleSyntax`. [Compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API) · [TypeScript import elision](https://www.typescriptlang.org/tsconfig/verbatimModuleSyntax.html)

| Option | Added dependencies | What it can index | Speed considerations |
| --- | --- | --- | --- |
| TypeScript Compiler API | None for Canopy | Compiler resolution, source declarations, and emit-aware import and re-export classification. A separate analysis would be needed to map calls to function declarations. | Building a compiler program costs more than parsing alone. This indexer runs an in-memory emit only for files with static references that may be erased. |
| dependency-cruiser | Additional CLI and resolution tooling | Mature module dependency rules, re-exports, cycles, and configurable pre-compilation edges. The output is module-level, so Canopy would still need a symbol extractor. | Supports caching. Its explicit pre-compilation classification mode adds work. [Options](https://github.com/sverweij/dependency-cruiser/blob/main/doc/options-reference.md) · [CLI](https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md) |
| ts-morph | Additional wrapper and dependencies | Convenient TypeScript declarations, imports, exports, and type APIs. Emit-aware edge classification and call analysis would still be Canopy’s responsibility. | Uses the TypeScript compiler and wraps its nodes. There is no comparative read-only indexing benchmark here. [API](https://ts-morph.com/) · [Performance notes](https://ts-morph.com/manipulation/performance) |
| Madge | Additional CLI/library and dependencies | Quick module graphs and cycle reports. Its TypeScript import filtering recognizes explicit type syntax, with a documented gap for implicit erasure. Symbol extraction needs a second tool. | A direct option for module-only checks. Its cycle and graph workflows do less analysis than a symbol index. [Madge](https://github.com/pahen/madge) · [Implicit type imports](https://github.com/pahen/madge/issues/443) |
| Oxc | Native parser and resolver bindings | Fast TS/JS AST with ESM metadata and a separate resolver. Compiler-accurate implicit erasure and cross-file symbol or call resolution would require additional integration. | The project publishes parser and resolver benchmarks. They measure components rather than a complete Canopy graph. [Parser](https://oxc.rs/docs/guide/usage/parser) · [Resolver](https://oxc.rs/docs/guide/usage/resolver) · [Benchmarks](https://oxc.rs/docs/guide/benchmarks) |

On this checkout, indexing Canopy’s 17 source modules with TypeScript 5.9.3 took about two seconds wall-clock, including validation and JSON output. The alternatives were compared from their documentation.

## Usage

Run from Canopy after `npm ci`.

```sh
node scripts/index-ts.mjs --root src --out dist/canopy-self.graph.json
npm test -- scripts/index-ts.test.mjs
```

Pass a different source directory to index another project. The script uses the nearest `tsconfig.json` or `jsconfig.json` for compiler options, including `extends` and `paths`. `--root` selects the files independently of the config’s `include` and `exclude`. The script uses the built Canopy core when present and the existing esbuild dependency to load the core’s ID and validation helpers in memory on a clean checkout.

The graph contains modules and module-level class and function declarations, including named function-valued bindings. `contains` links declarations to their modules. Paths relative to `--root` keep IDs stable across checkouts. The first directory sets `domainCluster`, the enclosing package manifest supplies `package`, and the relative directory path supplies `namespace`. Files under `component`, `components`, or `ui` get the `component` layer. Files under `worker` or `workers` and `*.worker.*` files get the `worker` layer. Other source files get `core`.

- `import` represents imports that survive compilation, including static `require()` and literal `import()`. An edge is marked asynchronous if all references on it use dynamic import.
- `re_export` records source re-exports that survive compilation. Even a wildcard re-export of a types-only module can survive as a module load.
- `type_import` records explicit type references and imports or re-exports erased by the compiler. It also covers unused bindings when the compiler elides the declaration. A module pair can carry both a runtime edge and a type edge.

Bare dependencies outside the source tree appear as external leaves, and unresolved or out-of-scope relative and `#` imports are listed on stderr. The graph reports runtime dependency cycle groups, including ones that involve lazy imports. Computed specifiers, worker URLs, bundler plug-ins, and function calls are outside this index. The chosen config applies across the scanned tree, so packages with different compiler configs can be indexed individually.
