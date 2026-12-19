# Roshambot telemetry infrastructure

Anonymous round telemetry for the Rock Paper Scissors learning game. AWS Lambda
Function URL backed by a DynamoDB table, deployed with Terraform.

## What gets stored

For every round (only when the player accepted the in-app consent banner):

```
playerMove   "Rock" | "Paper" | "Scissors"
aiMove       "Rock" | "Paper" | "Scissors"
result       "win"  | "loss"  | "tie"        (from the player's perspective)
strategy     "random" | "counter" | "pattern" | "learning"
modelArch    "dense" | "gru" | "transformer"
sessionId    random per-browser UUID         (no IP, no fingerprint)
sequence     last 6 rounds (move/move/result triples)
consentVersion  which wording of the consent banner the player accepted
ts           ISO timestamp
ttl          unix seconds, 90 days from write (DynamoDB auto-expires)
```

Rounds with no `consentVersion` are from before the banner mentioned the open
dataset. Their players agreed to the Stats tab only, so leave them out of
anything published.

No IP, no user agent, no account, no cookies.

## Deploy

```sh
cd infra
# install Lambda deps so they get bundled into the zip
cd lambda && npm install --omit=dev && cd ..

terraform init
terraform apply
```

Then take the `function_url` output and either:

1. Bake it into the production build:
   ```sh
   VITE_TELEMETRY_URL=https://<id>.lambda-url.us-east-1.on.aws npm run build
   ```
2. Or put it in a local `.env.production` file, which `npm run build` and
   `npm run deploy` pick up automatically. Git ignores that file, so each
   machine you build on needs its own copy.

## Tear down

```sh
terraform destroy
```

The DynamoDB table is deleted with all data. The only copy left is the local
backup below, if you have run it.

## Backing up rounds

DynamoDB deletes each round 90 days after it was recorded. To keep them:

```sh
cd infra/lambda && npm ci && cd ../..   # once, for the AWS SDK
node infra/scripts/backup-rounds.mjs
```

This copies every round in the table into `infra/backups/rounds.jsonl`, one
round per line, oldest first. Run it again whenever you like: it adds the
rounds that are new and never removes any, including ones the table has since
deleted. Run it at least every 90 days or the rounds in between are lost.

Git ignores `infra/backups/`. The file holds raw rounds with their session
ids, so keep it out of the repository.

### Off-machine copy

The local file is one copy on one disk. The hosted site's rounds are also kept
in a private Hugging Face dataset repo, `bshepp/roshambot-rounds-raw`. Refresh
it after each backup run, from the repository root:

```sh
hf upload bshepp/roshambot-rounds-raw infra/backups/rounds.jsonl rounds.jsonl --type dataset
```

That repo must stay private, and must not be switched to public later: its
history would be published with it. It holds raw session ids, and rounds with
no `consentVersion`, whose players agreed to the Stats tab only. The public
dataset on the roadmap will be a separate repo built from a cleaned export.

## API

* `POST /round`: takes a single round object as above (≤ 8 KB). Strictly
  validated: enum fields, `sessionId` limited to `[A-Za-z0-9_-]{1,64}`,
  `sequence` ≤ 10 entries each exactly `{playerMove, aiMove, result}`,
  `consentVersion` a whole number from 1 to 1000 when present.
  Returns 204; 400 on validation failure; 413 if oversized.
* `GET  /stats`: returns aggregated counts for the last 7 days. Responses
  are cached for ~60 s per warm Lambda container, so fresh rounds can take
  up to a minute to appear.

Validation unit tests: `cd lambda && node --test`. Backup script tests:
`node --test scripts/backup-rounds.test.mjs`.

CORS is restricted to `https://roshambot.briansheppard.com` and
`http://localhost:3000` by default; edit `allowed_origins` in `main.tf` to add
more.

## Cost

DynamoDB is on-demand billing; Lambda is pay-per-invoke. At hobby traffic levels
this should comfortably fit inside the AWS free tier. The TTL keeps the table
from growing unbounded, and `reserved_concurrent_executions = 10` bounds
worst-case spend on this public, unauthenticated endpoint.
