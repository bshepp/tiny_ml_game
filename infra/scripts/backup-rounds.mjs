// Copies every round in the telemetry table into a local file, so rounds are
// not lost when DynamoDB deletes them 90 days after they were recorded.
//
//   node infra/scripts/backup-rounds.mjs
//
// Each run adds the rounds that are new since the last run to
// infra/backups/rounds.jsonl (one round per line, oldest first). Rounds are
// never removed from that file, including ones the table has since expired.
// Git ignores that folder: it holds raw rounds, so don't commit it.
//
// Needs AWS credentials that can read the table, and `npm ci` in infra/lambda
// (the AWS SDK is loaded from there). Options: --table, --region, --out.

import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = join(HERE, '..', 'backups', 'rounds.jsonl');

// The table's primary key. `pk` is the day and `sk` starts with the timestamp,
// so sorting on this also puts rounds in the order they were played.
const keyOf = (round) => `${round.pk}|${round.sk}`;

// Adds the table's rounds to the ones already backed up. A round that is in
// the backup stays there untouched, whether or not the table still has it.
export const mergeRounds = (backedUp, fromTable) => {
  const byKey = new Map(backedUp.map((r) => [keyOf(r), r]));
  let added = 0;
  for (const r of fromTable) {
    if (byKey.has(keyOf(r))) continue;
    byKey.set(keyOf(r), r);
    added += 1;
  }
  const rounds = [...byKey.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, r]) => r);
  return { rounds, added };
};

export const parseJsonl = (text) =>
  text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));

export const toJsonl = (rounds) => rounds.map((r) => `${JSON.stringify(r)}\n`).join('');

const scanTable = async (table, region) => {
  const require = createRequire(join(HERE, '..', 'lambda', 'package.json'));
  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, ScanCommand } = require('@aws-sdk/lib-dynamodb');
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));

  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await ddb.send(new ScanCommand({ TableName: table, ConsistentRead: true, ExclusiveStartKey }));
    items.push(...(page.Items || []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
};

const day = (iso) => (iso || '').slice(0, 10);

const main = async () => {
  const { values } = parseArgs({
    options: {
      table: { type: 'string', default: 'roshambot-rounds' },
      region: { type: 'string', default: 'us-east-1' },
      out: { type: 'string', default: DEFAULT_OUT },
    },
  });
  const out = resolve(values.out);

  const backedUp = existsSync(out) ? parseJsonl(readFileSync(out, 'utf8')) : [];
  const fromTable = await scanTable(values.table, values.region);
  const { rounds, added } = mergeRounds(backedUp, fromTable);

  // Write beside the real file, check it reads back complete, then swap it in,
  // so a failed run can't leave a damaged or shorter backup behind.
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.tmp`;
  writeFileSync(tmp, toJsonl(rounds));
  const written = parseJsonl(readFileSync(tmp, 'utf8')).length;
  if (written !== rounds.length) {
    throw new Error(`refusing to replace the backup: wrote ${written} rounds, expected ${rounds.length}`);
  }
  renameSync(tmp, out);

  const expiries = fromTable.map((r) => r.ttl).filter(Number.isFinite);
  console.log(`Rounds in the table now : ${fromTable.length}`);
  console.log(`Already in the backup   : ${backedUp.length}`);
  console.log(`Added by this run       : ${added}`);
  console.log(`Total in the backup     : ${rounds.length}`);
  if (rounds.length) {
    console.log(`Backup covers           : ${day(rounds[0].ts)} to ${day(rounds[rounds.length - 1].ts)}`);
  }
  if (expiries.length) {
    const next = new Date(Math.min(...expiries) * 1000).toISOString();
    console.log(`Table next deletes on   : ${day(next)}`);
  }
  console.log(`Backup file             : ${out}`);
};

const runDirectly = () => {
  if (!process.argv[1]) return false;
  const [invoked, self] = [resolve(process.argv[1]), fileURLToPath(import.meta.url)];
  // Windows drive letters can differ in case between the two.
  return process.platform === 'win32' ? invoked.toLowerCase() === self.toLowerCase() : invoked === self;
};

if (runDirectly()) {
  main().catch((e) => {
    console.error(`Backup failed: ${e.message}`);
    process.exitCode = 1;
  });
}
