## Coding Style

### TypeScript Strictness and Runtime Target
All source compiles under `strict: true` with `noFallthroughCasesInSwitch`, `noImplicitOverride`, and `noUncheckedIndexedAccess` enabled; handle the `T | undefined` result of every index access. Target ESNext for the Node `>=22` engine declared in package.json (`engines` field) — do not downgrade target/lib to support older runtimes.

### Kebab-case TypeScript Filenames
Multi-word TypeScript filenames use kebab-case (e.g., `session-compaction.ts`, `agents-config.ts`), enforced by the `unicorn/filename-case` lint rule (test directories `__tests__`/`__mocks__` are exempt). The former snake_case tool-file exceptions are gone: tool modules are kebab-case files (`fork-task.ts`, `verify-template.ts`) whose registered `tool()` names simply stay snake_case (`fork_task`, `verify_template`).

### Project TypeScript Formatting
Use two-space indentation (no tabs), single-quoted strings, terminating semicolons, and trailing commas in multiline literals and arguments (enforced by Prettier — `.prettierrc`, 150 print width).

### ESLint-Enforced Limits
`eslint.config.mjs` is the source of truth for the lint gate (`bun run lint`, plus `lint:fix`/`lint:file`). All code must satisfy: `max-params: 2`, `max-lines-per-function: 50`, `max-lines: 250`, `complexity: 10`, `max-depth: 4`, `max-statements: 20`, `max-classes-per-file: 1`, `id-length` (min 2, `_` excepted), `eqeqeq: always`, and `@typescript-eslint/no-magic-numbers` (0, 1, -1, and array indexes ignored). Inline rule suppression is disabled (`noInlineConfig`) — never add `eslint-disable` comments; restructure the code instead. Tests are linted under the same limits; when one module's tests must split to respect the 250-line cap, extra topics go to `src/__tests__/integration/<module>-<topic>.test.ts`.

### Arrow-function const Exports
Export `const` arrow functions, constants, or interfaces; do not use function declarations. Only `src/index.ts` may default-export, and only the plugin factory (documented OpenCode handling policy). `src/tui.ts` is the one other sanctioned default-export: it must default-export the `{ id, tui }` module object the host TUI plugin loader expects.
