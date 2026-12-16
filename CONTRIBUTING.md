# Contributing

Thanks for wanting to help. A few things make a contribution easy to take.

## Before you start

- For anything larger than a small fix, open an issue first and say what you want to change and why.
- Read [AGENTS.md](AGENTS.md): it holds the rules the code is held to (the layer law, one settings file, one env file, tests that are never loosened) and applies to people as much as to coding agents.

## Making a change

```sh
pnpm install
pnpm ctl doctor          # names the adapters' missing keys; --production names what a server needs
pnpm check               # lint, types, tests, format and the policy checks
pnpm build
pnpm check:eve-build     # the agent's own build, which `pnpm build` does not run
```

- Work on a branch and open a pull request against `main`.
- A fix comes with a test that fails without it.
- Keep a pull request to one thing.

## Licence of contributions

UltraAgent is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE), and the copyright holders also offer it under separate commercial terms. By sending a contribution you agree that it is licensed under the project's licence, and that the copyright holders may also license it under other terms, commercial ones included. If you cannot agree to that, please do not send the contribution.

## Security

Please do not open a public issue for a security problem. See [SECURITY.md](SECURITY.md).
