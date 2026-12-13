# Printer CLI sources

The files in this folder are contiguous sections of the standalone
`public/install/klippee.py` client. `scripts/build-printer-cli.mjs` joins them
in its explicit `sourceModules` order with the original blank-line spacing.
Their Python definitions share one global namespace when assembled, so the
generated client stays dependency-light and compatible with Python 3.7 on
printer hosts.

After editing these modules, run `npm run build:printer-cli`. The CLI test suite
runs the builder in check mode and fails if the checked-in client is stale.
