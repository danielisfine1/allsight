# Contributing

Thank you for looking. Bug reports and ideas are welcome as issues now; pull requests are welcome once the contributor agreement below is in place.

## Before you start

- Read `README.md`: the layout, how the pieces talk, and every script. Then `AGENTS.md`: the rules every change follows (tenancy, the collector's contract, migrations, credentials). A pull request that breaks one of them can't be merged, however good it is otherwise.
- For anything bigger than a fix, open an issue first so we can agree on the shape before you write it.
- Security problems go to `SECURITY.md`, not an issue.

## Making a change

1. Set up as the README's Local setup describes (Postgres in Docker, `npm run db:migrate`, `npm run dev`).
2. Keep the change to one thing. Schema changes are new files in `migrations/`; never edit one that exists.
3. Run the checks: `npm run lint`, `npm run typecheck`, `npm test`, and `npm run test -w server` (it needs the database).
4. Say in the pull request what changed and why, and how you checked it.

## Licensing of contributions

AllSight is under the Functional Source License (`LICENSE.md`); the code that runs on customers' sites (`collectors/bd/`, `packages/allsight-next/`, `tag/`) is under MIT. Contributions will need a contributor license agreement, which is being prepared. Until it is published, outside pull requests can't be merged.
