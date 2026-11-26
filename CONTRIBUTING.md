# Contributing to OpenSCRUM

Thank you for helping. OpenSCRUM is licensed under the [GNU Affero General Public License v3.0](LICENSE), and it will stay that way: every contribution is accepted under the same licence.

## Sign off your commits

We use the [Developer Certificate of Origin](https://developercertificate.org) (DCO) instead of a contributor licence agreement. By signing off a commit, you certify that you wrote it, or otherwise have the right to submit it under the project's licence.

Add the sign-off with `git commit -s`, which appends a line like this to the message:

```
Signed-off-by: Your Name <you@example.com>
```

Use your real name and an email address you can be reached at. Every commit in a pull request needs one. To add it to commits you have already made, run `git rebase --signoff main` and force-push the branch.

## Before you open a pull request

- Read the [README](README.md) for how to run the app, the tests and the documentation locally.
- Run `pnpm typecheck`, `pnpm test` and `pnpm build`.
- Update the documentation in `docs/` in the same change as any change to behaviour, settings or install steps.
- Keep database migrations backward-compatible with the previous release. See [Safe database migrations](README.md#safe-database-migrations).
- Write new interface text in the English translation files and through the translation functions, not straight into screens. See [Contributing translations](docs/contributing-translations.md).

## Reporting a security problem

Please don't open a public issue for a security problem. Email support@open-scrum.com instead. [SECURITY.md](SECURITY.md) says what to include and what to expect.
