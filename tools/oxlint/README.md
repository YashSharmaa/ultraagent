# Repository-owned Oxlint rules

The `next` plugin is a local adaptation of the Next.js architecture rules from
the Merit Systems Foundation repository at commit
`712131d17f4089097c4636e0dc924be1a108cb96`.

It is kept local because this repository cannot depend on Foundation's
internal packages. The adaptation supports both root-level `app/` and
`src/app/` Next.js projects. Rule activation belongs in the root
`.oxlintrc.jsonc`.

The `architecture` plugin enforces the layer law in `docs/architecture.md`
section 2. Root `proxy.ts` is treated as web-owned. Violations are reported on
static imports and exports, type imports, dynamic imports, and Vitest or Jest
module mocks. A computed import specifier in any production layer is an error,
since it could not be checked.

- `no-forbidden-layer-imports` covers the dependency direction across every
  layer. Core and config work from an allow list, and the vendor deny list lives
  in `architecture/vendor-policy.ts`. Production code cannot import a test path or
  a path no layer owns, including `node_modules` by file path and symlinks, and
  `agent/` reaches `compose/` only through `stack`, `door` and `production`.
- `no-module-mutable-state` bans module-level state in `core/` and `adapters/`,
  including inside `as const`, readonly annotations and `Object.freeze`. A
  module-level call result counts as state unless its callee is on a short allow
  list of pure functions.
- `no-ambient-environment` bans `process`, including through `globalThis`,
  `global`, `self` and `window`, and `import.meta.env` in `core/`, `config/` and
  `adapters/`, whatever the file is called, so the `env.ts` lint exemption cannot
  become a way for an adapter to read another vendor's secret.

The `anti-slop` plugin vendors the generic rules and shared helpers from
[`dmmulroy/anti-slop`](https://github.com/dmmulroy/anti-slop) at commit
`0b863049ca2173b74ae6ebf1f8d0f6f911f9a220`. The upstream Effect integration
is intentionally excluded. Its MIT license is included in the plugin folder.
The RuleTester cases under `anti-slop/tests` adapt the upstream suite at the
same commit and add local coverage for upstream gaps. Refresh those cases
whenever the vendored source is updated.
