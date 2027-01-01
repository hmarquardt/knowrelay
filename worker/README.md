# Cloudflare Worker

The Worker serves the KnowRelay app and API at `https://knowrelay.elasticbanana.com`. The production release command binds D1 as `DB` and R2 as `MEDIA_BUCKET`.

```sh
npm --prefix app ci --ignore-scripts
app/node_modules/.bin/tsc -p worker/tsconfig.json
npm --prefix worker test
node tools/deploy_production.mjs --dry-run
```

See the [deployment and rollback runbook](../docs/deployment-and-rollback.md) for the production command, credential setup, and runtime checks.
