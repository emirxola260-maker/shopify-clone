# Contributing to Shopcraft

Thanks for taking a look. Bug reports, questions, docs fixes and code are all welcome.

## Reporting a problem

Open an issue with what you did, what you expected and what happened. For a **security problem**,
open an issue that says only that you found one and which area it is in, without the details, and a
maintainer will arrange a private way to send them.

## Making a change

1. For anything larger than a small fix, open an issue first so we can agree on the approach.
2. Set the project up with "Getting started" in the README.
3. Before opening a pull request, run:

   ```bash
   pnpm typecheck
   pnpm lint
   pnpm test
   ```

   `pnpm test` needs the local Postgres running with the migrations applied. If you changed a page,
   also run its browser spec: `pnpm exec playwright test tests/e2e/<file> --project=chrome --no-deps`.
4. Add a test that fails without your change.

## House rules

- **Original code only.** Do not copy code, themes, text or assets from Shopify or its open-source projects.
- **This is a recent Next.js.** Read the guide in `node_modules/next/dist/docs/` before relying on memory.
- **Every query is scoped to a store.** A row from another store must read as "not found".
- **Money is integer minor units**, never a float.
- **Compare email addresses with `lower()` on both sides**, never `ILIKE`: `_` and `%` are wildcards.
- **Schema changes** need a new migration; never edit one that is already committed.
- **A new environment variable** goes in `.env.example` with a comment (a test checks this).

`docs/PLAN.md` explains why most things are the way they are, and lists the known gaps, which are a
good place to find something to work on.

By contributing you agree that your work is released under the project's MIT license.
