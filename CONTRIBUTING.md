# Contributing

Thank you for helping. Please follow the [code of conduct](CODE_OF_CONDUCT.md), and report security problems
[privately](docs/SECURITY.md).

For anything bigger than a small fix, open an issue first, so no work is wasted.

## Branches

This project uses Git Flow:

| Branch      | Starts from | Goes to              | For                       |
| ----------- | ----------- | -------------------- | ------------------------- |
| `main`      |             |                      | Released versions only    |
| `develop`   | `main`      |                      | The next version          |
| `feature/*` | `develop`   | `develop`            | New work and normal fixes |
| `release/*` | `develop`   | `main` and `develop` | Preparing a version       |
| `hotfix/*`  | `main`      | `main` and `develop` | Urgent fixes of a release |

## Make a change

1. Create your branch from `develop`, for example `feature/search-log`.
2. Set up the project as described in [Build PhonePilot](docs/BUILDING.md).
3. Keep the change small and about one thing. Add tests for new behaviour.
4. Run the checks:

   ```powershell
   pnpm check
   ```

   They use a pretend phone, so you do not need a real one. `pnpm format` fixes the formatting.

5. Add a line under _Unreleased_ in the [changelog](CHANGELOG.md).
6. Open a pull request to `develop`, and say how you tested it.

## The protocol

`packages/protocol` is shared with [PhonePilot-Mobile](https://github.com/axcel-blade/PhonePilot-Mobile). After changing a schema or fixture, run
`pnpm sync:mobile` with both repositories next to each other, and open a pull request in both.

## Rules that must not change

- Permissions are enforced in core, never only in the MCP server or a screen.
- Sensitive tools always ask the owner. No answer means no.
- An action that may already have happened is never repeated automatically.
- Password fields are never typed into or returned.
- No raw shell tool, no hidden mode, no telemetry and no cloud server.
- If something is not supported, return a clear error. Never pretend that it worked.

## Licence

Your contribution is published under the [MIT License](LICENSE), like the rest of the project.
