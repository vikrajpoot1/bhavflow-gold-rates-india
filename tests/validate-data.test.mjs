/**
 * Tests for scripts/validate-data.mjs - the gate that .github/workflows/sync.yml runs
 * before it commits anything. Run with `node --test tests/`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  DAILY_HEADER,
  MONTHLY_HEADER,
  validate,
} from '../scripts/validate-data.mjs';

const ROOT = join(import.meta.dirname, '..');
const realDaily = readFileSync(join(ROOT, 'bhavflow-daily-rates.csv'), 'utf8');
const realMonthly = readFileSync(join(ROOT, 'bhavflow-monthly-average-rates.csv'), 'utf8');

function makeRow(date, gold24, basis = 'recorded', override = {}) {
  return {
    date,
    gold24_inr_per_10g: gold24,
    gold22_inr_per_10g: Math.round((gold24 * 22) / 24),
    gold18_inr_per_10g: Math.round(gold24 * 0.75),
    silver999_inr_per_kg: 150000,
    basis,
    ...override,
  };
}

function dailyCsv(rows) {
  const lines = rows.map((row) =>
    [
      row.date,
      row.gold24_inr_per_10g,
      row.gold22_inr_per_10g,
      row.gold18_inr_per_10g,
      row.silver999_inr_per_kg,
      row.basis,
    ].join(','),
  );
  return [DAILY_HEADER, ...lines].join('\n') + '\n';
}

function monthlyCsv(rows) {
  const months = new Map();
  for (const row of rows) {
    const month = row.date.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(row);
  }
  const lines = [];
  for (const [month, monthRows] of months) {
    const mean = (column) =>
      Math.round(monthRows.reduce((sum, row) => sum + Number(row[column]), 0) / monthRows.length);
    lines.push(
      [
        month,
        mean('gold24_inr_per_10g'),
        mean('gold22_inr_per_10g'),
        mean('gold18_inr_per_10g'),
        mean('silver999_inr_per_kg'),
        monthRows.length,
      ].join(','),
    );
  }
  return [MONTHLY_HEADER, ...lines].join('\n') + '\n';
}

const baseRows = [makeRow('2026-12-29', 123844), makeRow('2026-12-30', 124337)];

function run({ rows = baseRows, headRows = null, monthly = null, headMonthly = null, today = '2026-12-30' } = {}) {
  return validate({
    dailyText: dailyCsv(rows),
    monthlyText: monthly ?? monthlyCsv(rows),
    headDailyText: headRows ? dailyCsv(headRows) : null,
    headMonthlyText: headMonthly ?? (headRows ? monthlyCsv(headRows) : null),
    today,
  });
}

function codes(report) {
  return report.errors.map((error) => error.code);
}

test('the committed dataset passes the gate', () => {
  const report = validate({
    dailyText: realDaily,
    monthlyText: realMonthly,
    headDailyText: realDaily,
    headMonthlyText: realMonthly,
    today: '2026-12-30',
  });
  assert.deepEqual(codes(report), []);
  assert.equal(report.newest, '2026-12-30');
  assert.equal(report.commitMessage, 'Daily data 2026-12-30');
});

test('a clean append passes with no HEAD file yet', () => {
  const report = run();
  assert.deepEqual(codes(report), []);
  assert.equal(report.commitMessage, 'Daily data 2026-12-30');
});

test('a changed header fails closed', () => {
  const broken = realDaily.replace('date,gold24_inr_per_10g', 'Date,gold24_inr_per_10g');
  const report = validate({ dailyText: broken, monthlyText: realMonthly, today: '2026-12-30' });
  assert.ok(codes(report).includes('header.daily'));
});

test('a row count below HEAD fails closed', () => {
  const report = run({ rows: [baseRows[0]], headRows: baseRows });
  assert.ok(codes(report).includes('rows.head.daily'));
});

test('a removed date fails closed', () => {
  const rows = [makeRow('2026-12-29', 123844), makeRow('2026-12-31', 124000)];
  const report = run({ rows, headRows: baseRows, today: '2026-12-31' });
  assert.ok(codes(report).includes('date.removed'));
});

test('dates out of order fail closed', () => {
  const rows = [makeRow('2026-12-30', 124337), makeRow('2026-12-29', 123844)];
  const report = run({ rows, today: '2026-12-30' });
  assert.ok(codes(report).includes('date.order'));
});

test('a duplicate date fails closed', () => {
  const rows = [...baseRows, makeRow('2026-12-30', 124400)];
  const report = run({ rows });
  assert.ok(codes(report).includes('date.duplicate'));
});

test('a non-numeric price fails closed', () => {
  const rows = [makeRow('2026-12-29', 123844), makeRow('2026-12-30', 124337, 'recorded', { gold24_inr_per_10g: '124337.50' })];
  const report = run({ rows });
  assert.ok(codes(report).includes('price.numeric'));
});

test('a row with the wrong field count fails closed', () => {
  const text = dailyCsv(baseRows).replace('2026-12-30,124337', '2026-12-30,124,337');
  const report = validate({ dailyText: text, monthlyText: monthlyCsv(baseRows), today: '2026-12-30' });
  assert.ok(codes(report).includes('columns'));
});

test('a zero price fails closed', () => {
  const rows = [makeRow('2026-12-29', 123844), makeRow('2026-12-30', 0, 'recorded', { gold22_inr_per_10g: 0 })];
  const report = run({ rows });
  assert.ok(codes(report).includes('price.positive'));
});

test('a broken 22K formula fails closed', () => {
  const bad = makeRow('2026-12-30', 124337, 'recorded', { gold22_inr_per_10g: Math.round(124337 * 0.8) });
  const report = run({ rows: [baseRows[0], bad] });
  assert.ok(codes(report).includes('formula.gold22_18'));
});

test('a one-rupee rounding wobble on 22K/18K passes', () => {
  const wobble = makeRow('2026-12-30', 124337, 'recorded', {
    gold22_inr_per_10g: Math.round((124337 * 22) / 24) + 1,
    gold18_inr_per_10g: Math.round(124337 * 0.75) - 1,
  });
  const report = run({ rows: [baseRows[0], wobble] });
  assert.deepEqual(codes(report), []);
});

test('a stale newest row fails closed', () => {
  const report = run({ today: '2027-01-02' });
  assert.ok(codes(report).includes('freshness'));
});

test('a future newest row fails closed', () => {
  const report = run({ today: '2026-12-29' });
  assert.ok(codes(report).includes('future'));
});

test('a newest date behind HEAD fails closed', () => {
  const report = run({ rows: [baseRows[0]], headRows: baseRows, today: '2026-12-30' });
  assert.ok(codes(report).includes('newest.backwards'));
});

test('an unknown basis fails closed, provisional is accepted', () => {
  const unknown = run({ rows: [baseRows[0], makeRow('2026-12-30', 124337, 'estimated')] });
  assert.ok(codes(unknown).includes('basis.value'));

  const provisional = run({ rows: [baseRows[0], makeRow('2026-12-30', 124337, 'provisional')] });
  assert.deepEqual(codes(provisional), []);
});

test('a monthly average that does not recompute fails closed', () => {
  const monthly = monthlyCsv(baseRows).replace(/\n2026-12,(\d+)/, (match, value) => `\n2026-12,${Number(value) + 5}`);
  const report = run({ monthly });
  assert.ok(codes(report).includes('monthly.recompute'));
});

test('a wrong days_counted fails closed', () => {
  const monthly = monthlyCsv(baseRows).replace(/,2\n$/, ',3\n');
  const report = run({ monthly });
  assert.ok(codes(report).includes('monthly.days_counted'));
});

test('a month missing from the monthly file fails closed', () => {
  const monthly = monthlyCsv(baseRows).replace(/\n2026-12,[^\n]*/, '');
  const report = run({ monthly });
  assert.ok(codes(report).includes('monthly.months'));
});

test('a monthly header change fails closed', () => {
  const monthly = monthlyCsv(baseRows).replace('month,gold24', 'Month,gold24');
  const report = run({ monthly });
  assert.ok(codes(report).includes('header.monthly'));
});

test('an older row that changed is named in the commit message', () => {
  const rows = [
    makeRow('2026-12-29', 123000),
    baseRows[1],
    makeRow('2026-12-31', 124500),
  ];
  const report = run({ rows, headRows: baseRows, today: '2026-12-31' });
  assert.deepEqual(codes(report), []);
  assert.deepEqual(report.revised, ['2026-12-29']);
  assert.equal(report.commitMessage, 'Daily data 2026-12-31 - revise 2026-12-29');
});

test('a plain new day gets no revise marker', () => {
  const rows = [...baseRows, makeRow('2026-12-31', 124500)];
  const report = run({ rows, headRows: baseRows, today: '2026-12-31' });
  assert.deepEqual(report.revised, []);
  assert.equal(report.commitMessage, 'Daily data 2026-12-31');
});
