// Unit tests for the merge step of the rounds backup.
// Run with: node --test infra/scripts/backup-rounds.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeRounds, parseJsonl, toJsonl } from './backup-rounds.mjs';

const round = (day, time, id, extra = {}) => ({
  pk: `ROUND#${day}`,
  sk: `${day}T${time}.000Z#${id}`,
  playerMove: 'Rock',
  ...extra,
});

test('keeps backed-up rounds that the table has since expired', () => {
  const old = round('2026-10-29', '10:00:00', 'a');
  const recent = round('2026-12-18', '09:00:00', 'b');

  const { rounds, added } = mergeRounds([old], [recent]);

  assert.deepEqual(rounds, [old, recent]);
  assert.equal(added, 1);
});

test('does not duplicate rounds that are already backed up', () => {
  const a = round('2026-10-29', '10:00:00', 'a');
  const b = round('2026-10-29', '10:00:05', 'b');

  const { rounds, added } = mergeRounds([a, b], [a, b]);

  assert.deepEqual(rounds, [a, b]);
  assert.equal(added, 0);
});

test('never rewrites a round that is already backed up', () => {
  const saved = round('2026-10-29', '10:00:00', 'a', { playerMove: 'Paper' });
  const fromTable = round('2026-10-29', '10:00:00', 'a', { playerMove: 'Scissors' });

  const { rounds } = mergeRounds([saved], [fromTable]);

  assert.deepEqual(rounds, [saved]);
});

test('orders rounds oldest first whatever order the table returns them in', () => {
  const first = round('2026-10-29', '10:00:00', 'a');
  const second = round('2026-10-29', '10:00:05', 'b');
  const third = round('2026-11-02', '08:00:00', 'c');

  const { rounds } = mergeRounds([], [third, first, second]);

  assert.deepEqual(rounds, [first, second, third]);
});

test('a backup file reads back as the rounds that were written', () => {
  const rounds = [
    round('2026-10-29', '10:00:00', 'a', { sequence: [{ playerMove: 'Rock', aiMove: 'Paper', result: 'loss' }] }),
    round('2026-11-02', '08:00:00', 'c', { ttl: 1800000000 }),
  ];

  assert.deepEqual(parseJsonl(toJsonl(rounds)), rounds);
  assert.deepEqual(parseJsonl(toJsonl([])), []);
});
