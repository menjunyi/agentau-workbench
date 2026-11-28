# Working in this repository

Start with [README.md](README.md) for installation and [docs/wiki/index.md](docs/wiki/index.md) for the source guide. Read only the pages relevant to the current change.

The project execution boundary is a dedicated Lima VM. Preserve project binding, owner-only state, one-use desktop authorization and Stop revocation. Never add a host-shell fallback or include local profiles, keys, sessions or runtime data in source.

After changing documented behavior, update the relevant README/guide and its source snapshot. Source and actual acceptance evidence take precedence over an older generated guide. Run `npm run check`, `npm test` and the applicable native desktop checks; record unavailable platforms honestly in `docs/acceptance.md`.
