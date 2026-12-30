#!/usr/bin/env node
/**
 * Validation gate for the bhavflow-gold-rates-india dataset mirror.
 *
 * Runs in .github/workflows/sync.yml after the two CSVs are downloaded and BEFORE
 * anything is staged, and it fails closed: one failed check exits 1, so the job
 * never commits or pushes. The same checks run on every push through
 * tests/validate-data.test.mjs.
 *
 * Usage:
 *   node scripts/validate-data.mjs --incoming <dir> --repo <dir> [--github-output <file>] [--today <YYYY-MM-DD>]
 *
 * Notes on the checks that are not literal transcriptions of the brief:
 *  - gold22 / gold18 are compared to round(gold24 * 22/24) and round(gold24 * 0.75)
 *    with a tolerance of 1 rupee. The site computes 22K and 18K from the unrounded
 *    24K value and then rounds each one, so against the rounded 24K the result can
 *    sit 1 rupee either way. On the 30 Dec 2026 data 183 of 431 rows differ by
 *    exactly 1 rupee, none by more. Exact equality would refuse every commit.
 *    The owner approved this 1 rupee tolerance on 31 Dec 2026; a difference above
 *    1 rupee still fails the gate.
 *  - `provisional` is accepted as a basis value so that the site can start marking
 *    the current day without breaking this sync.
 */

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DAILY_FILE = 'bhavflow-daily-rates.csv';
export const MONTHLY_FILE = 'bhavflow-monthly-average-rates.csv';
export const DAILY_HEADER =
  'date,gold24_inr_per_10g,gold22_inr_per_10g,gold18_inr_per_10g,silver999_inr_per_kg,basis';
export const MONTHLY_HEADER =
  'month,gold24_inr_per_10g,gold22_inr_per_10g,gold18_inr_per_10g,silver999_inr_per_kg,days_counted';
export const PRICE_COLUMNS = [
  'gold24_inr_per_10g',
  'gold22_inr_per_10g',
  'gold18_inr_per_10g',
  'silver999_inr_per_kg',
];
export const BASIS_VALUES = ['recorded', 'backfilled', 'provisional'];
export const MAX_AGE_DAYS = 2;
export const FORMULA_TOLERANCE = 1;

const DAY_MS = 86400000;
const IST_OFFSET_MS = 5.5 * 3600 * 1000;

export function istToday(now = Date.now()) {
  return new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value;
}

function dayNumber(date) {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

function csvLines(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines;
}

function parseRows(text, fieldCount, names) {
  const errors = [];
  const lines = csvLines(text);
  if (!lines.length) return { header: '', rows: [], errors: [{ message: 'file is empty' }] };
  const header = lines[0].trim();
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = lines[i].split(',').map((cell) => cell.trim());
    if (cells.length !== fieldCount) {
      errors.push({ message: `line ${i + 1}: expected ${fieldCount} fields, got ${cells.length}` });
      continue;
    }
    const row = { line: i + 1 };
    names.forEach((name, index) => {
      row[name] = cells[index];
    });
    rows.push(row);
  }
  return { header, rows, errors };
}

export function parseDaily(text) {
  return parseRows(text, 6, ['date', ...PRICE_COLUMNS, 'basis']);
}

export function parseMonthly(text) {
  return parseRows(text, 6, ['month', ...PRICE_COLUMNS, 'days_counted']);
}

function numbersOnly(value) {
  return /^\d+$/.test(value);
}

function monthlyFromDaily(dailyRows) {
  const months = new Map();
  for (const row of dailyRows) {
    const month = row.date.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(row);
  }
  return months;
}

function fmtList(items, limit = 4) {
  return items.length <= limit ? items.join(', ') : `${items.slice(0, limit).join(', ')} (+${items.length - limit} more)`;
}

export function validate({
  dailyText,
  monthlyText,
  headDailyText = null,
  headMonthlyText = null,
  today = istToday(),
}) {
  const results = [];
  const record = (ok, code, message) => {
    results.push({ ok, code, message });
    return ok;
  };

  const daily = parseDaily(dailyText ?? '');
  const monthly = parseMonthly(monthlyText ?? '');
  const headDaily = headDailyText === null ? null : parseDaily(headDailyText);
  const headMonthly = headMonthlyText === null ? null : parseMonthly(headMonthlyText);

  // 1. exact header
  record(
    daily.header === DAILY_HEADER,
    'header.daily',
    daily.header === DAILY_HEADER
      ? 'daily header matches exactly'
      : `daily header is "${daily.header}", expected "${DAILY_HEADER}"`,
  );
  record(
    monthly.header === MONTHLY_HEADER,
    'header.monthly',
    monthly.header === MONTHLY_HEADER
      ? 'monthly header matches exactly'
      : `monthly header is "${monthly.header}", expected "${MONTHLY_HEADER}"`,
  );

  // 2. field count per row
  const columnErrors = [...daily.errors, ...monthly.errors];
  record(
    columnErrors.length === 0,
    'columns',
    columnErrors.length === 0
      ? 'every row has the expected field count'
      : fmtList(columnErrors.map((error) => error.message)),
  );

  // 3. dates: format, order, duplicates
  const dates = daily.rows.map((row) => row.date);
  const badDates = dates.filter((date) => !isIsoDate(date));
  record(
    badDates.length === 0,
    'date.format',
    badDates.length === 0
      ? `all ${dates.length} dates are YYYY-MM-DD`
      : `${badDates.length} bad date(s): ${fmtList(badDates)}`,
  );

  const duplicateDates = [...new Set(dates.filter((date, index) => dates.indexOf(date) !== index))];
  record(
    duplicateDates.length === 0,
    'date.duplicate',
    duplicateDates.length === 0 ? 'no duplicate dates' : `duplicate date(s): ${fmtList(duplicateDates)}`,
  );

  const outOfOrder = [];
  for (let i = 1; i < dates.length; i += 1) {
    if (isIsoDate(dates[i - 1]) && isIsoDate(dates[i]) && dayNumber(dates[i]) <= dayNumber(dates[i - 1])) {
      outOfOrder.push(`${dates[i - 1]} then ${dates[i]}`);
    }
  }
  record(
    outOfOrder.length === 0,
    'date.order',
    outOfOrder.length === 0
      ? 'dates strictly increase, oldest first'
      : `date order breaks: ${fmtList(outOfOrder)}`,
  );

  // 4. prices: numeric and positive
  const nonNumeric = [];
  const nonPositive = [];
  for (const row of daily.rows) {
    for (const column of PRICE_COLUMNS) {
      const value = row[column];
      if (!numbersOnly(value)) nonNumeric.push(`${row.date} ${column}="${value}"`);
      else if (Number(value) <= 0) nonPositive.push(`${row.date} ${column}=${value}`);
    }
  }
  record(
    nonNumeric.length === 0,
    'price.numeric',
    nonNumeric.length === 0
      ? 'every price is a whole number'
      : `${nonNumeric.length} non-numeric price(s): ${fmtList(nonNumeric)}`,
  );
  record(
    nonPositive.length === 0,
    'price.positive',
    nonPositive.length === 0
      ? 'every price is positive'
      : `${nonPositive.length} non-positive price(s): ${fmtList(nonPositive)}`,
  );

  // 5. gold22 = round(gold24 * 22/24), gold18 = round(gold24 * 0.75), within FORMULA_TOLERANCE
  const formulaIssues = [];
  const formulaWobble = [];
  for (const row of daily.rows) {
    const { gold24_inr_per_10g: g24, gold22_inr_per_10g: g22, gold18_inr_per_10g: g18 } = row;
    if (!numbersOnly(g24) || !numbersOnly(g22) || !numbersOnly(g18)) continue;
    const base = Number(g24);
    const expected22 = Math.round((base * 22) / 24);
    const expected18 = Math.round(base * 0.75);
    const delta22 = Number(g22) - expected22;
    const delta18 = Number(g18) - expected18;
    if (Math.abs(delta22) > FORMULA_TOLERANCE) formulaIssues.push(`${row.date} 22K ${g22} vs ${expected22}`);
    else if (delta22 !== 0) formulaWobble.push(row.date);
    if (Math.abs(delta18) > FORMULA_TOLERANCE) formulaIssues.push(`${row.date} 18K ${g18} vs ${expected18}`);
    else if (delta18 !== 0) formulaWobble.push(row.date);
  }
  record(
    formulaIssues.length === 0,
    'formula.gold22_18',
    formulaIssues.length === 0
      ? `gold22 and gold18 follow the 24K formula within ${FORMULA_TOLERANCE} rupee (${formulaWobble.length} row(s) at the rounding edge)`
      : `${formulaIssues.length} formula break(s): ${fmtList(formulaIssues)}`,
  );

  // 6. basis vocabulary
  const badBasis = daily.rows.filter((row) => !BASIS_VALUES.includes(row.basis)).map((row) => `${row.date}="${row.basis}"`);
  record(
    badBasis.length === 0,
    'basis.value',
    badBasis.length === 0
      ? `basis is one of ${BASIS_VALUES.join('/')}`
      : `unknown basis: ${fmtList(badBasis)}`,
  );

  // 7. freshness in IST, and nothing from the future
  const newest = dates.length ? dates[dates.length - 1] : null;
  if (newest && isIsoDate(newest)) {
    const age = dayNumber(today) - dayNumber(newest);
    record(
      age <= MAX_AGE_DAYS,
      'freshness',
      age <= MAX_AGE_DAYS
        ? `newest row ${newest} is ${age} day(s) old (IST today ${today})`
        : `newest row ${newest} is ${age} days old, limit is ${MAX_AGE_DAYS} (IST today ${today})`,
    );
    record(
      age >= 0,
      'future',
      age >= 0 ? `newest row ${newest} is not in the future` : `newest row ${newest} is after IST today ${today}`,
    );
  } else {
    record(false, 'freshness', 'no readable newest date');
  }

  // 8. against HEAD: row counts, no removed dates, newest does not move backwards
  const changedDates = [];
  const revised = [];
  if (headDaily && headDaily.rows.length) {
    record(
      daily.rows.length >= headDaily.rows.length,
      'rows.head.daily',
      daily.rows.length >= headDaily.rows.length
        ? `daily rows ${daily.rows.length} vs HEAD ${headDaily.rows.length}`
        : `daily rows dropped from ${headDaily.rows.length} to ${daily.rows.length}`,
    );

    const newByDate = new Map(daily.rows.map((row) => [row.date, row]));
    const removed = headDaily.rows.map((row) => row.date).filter((date) => !newByDate.has(date));
    record(
      removed.length === 0,
      'date.removed',
      removed.length === 0 ? 'no date present in HEAD is missing' : `date(s) removed: ${fmtList(removed)}`,
    );

    const headNewest = headDaily.rows[headDaily.rows.length - 1].date;
    record(
      newest !== null && isIsoDate(newest) && isIsoDate(headNewest) && dayNumber(newest) >= dayNumber(headNewest),
      'newest.backwards',
      newest !== null && isIsoDate(newest) && isIsoDate(headNewest) && dayNumber(newest) >= dayNumber(headNewest)
        ? `newest date ${newest} is not behind HEAD ${headNewest}`
        : `newest date moved back: HEAD ${headNewest}, download ${newest}`,
    );

    for (const [date, row] of newByDate) {
      const previous = headDaily.rows.find((item) => item.date === date);
      if (!previous) {
        changedDates.push(date);
        continue;
      }
      const changed = PRICE_COLUMNS.some((column) => previous[column] !== row[column]) || previous.basis !== row.basis;
      if (changed) {
        changedDates.push(date);
        if (newest !== null && dayNumber(date) < dayNumber(newest)) revised.push(date);
      }
    }
    revised.sort();
  } else {
    record(true, 'rows.head.daily', 'no HEAD daily file yet, HEAD checks skipped');
  }

  if (headMonthly && headMonthly.rows.length) {
    record(
      monthly.rows.length >= headMonthly.rows.length,
      'rows.head.monthly',
      monthly.rows.length >= headMonthly.rows.length
        ? `monthly rows ${monthly.rows.length} vs HEAD ${headMonthly.rows.length}`
        : `monthly rows dropped from ${headMonthly.rows.length} to ${monthly.rows.length}`,
    );
    const months = new Set(monthly.rows.map((row) => row.month));
    const removedMonths = headMonthly.rows.map((row) => row.month).filter((month) => !months.has(month));
    record(
      removedMonths.length === 0,
      'month.removed',
      removedMonths.length === 0 ? 'no month present in HEAD is missing' : `month(s) removed: ${fmtList(removedMonths)}`,
    );
  }

  // 9. monthly file recomputes from the daily file within 1 rupee
  const months = monthlyFromDaily(daily.rows);
  const monthOrder = monthly.rows.map((row) => row.month);
  const badMonths = monthOrder.filter((month) => !/^\d{4}-\d{2}$/.test(month));
  const duplicateMonths = [...new Set(monthOrder.filter((month, index) => monthOrder.indexOf(month) !== index))];
  record(
    badMonths.length === 0 && duplicateMonths.length === 0,
    'monthly.month',
    badMonths.length === 0 && duplicateMonths.length === 0
      ? `${monthOrder.length} months, each YYYY-MM once`
      : `bad month(s) ${fmtList(badMonths)}, duplicate(s) ${fmtList(duplicateMonths)}`,
  );

  const unsorted = [];
  for (let i = 1; i < monthOrder.length; i += 1) {
    if (monthOrder[i - 1] >= monthOrder[i]) unsorted.push(`${monthOrder[i - 1]} then ${monthOrder[i]}`);
  }
  record(
    unsorted.length === 0,
    'monthly.order',
    unsorted.length === 0 ? 'months are sorted' : `month order breaks: ${fmtList(unsorted)}`,
  );

  const monthSetIssues = [];
  for (const month of months.keys()) if (!monthOrder.includes(month)) monthSetIssues.push(`daily has ${month}, monthly does not`);
  for (const month of monthOrder) if (!months.has(month)) monthSetIssues.push(`monthly has ${month}, daily does not`);
  record(
    monthSetIssues.length === 0,
    'monthly.months',
    monthSetIssues.length === 0 ? 'every month matches between the two files' : fmtList(monthSetIssues),
  );

  const dayCountIssues = [];
  const recomputeIssues = [];
  for (const row of monthly.rows) {
    const dailyRows = months.get(row.month);
    if (!dailyRows) continue;
    if (!numbersOnly(row.days_counted) || Number(row.days_counted) !== dailyRows.length) {
      dayCountIssues.push(`${row.month} days_counted ${row.days_counted} vs ${dailyRows.length} daily rows`);
      continue;
    }
    for (const column of PRICE_COLUMNS) {
      if (!numbersOnly(row[column])) {
        recomputeIssues.push(`${row.month} ${column}="${row[column]}"`);
        continue;
      }
      const mean = dailyRows.reduce((sum, item) => sum + Number(item[column]), 0) / dailyRows.length;
      const expected = Math.round(mean);
      const delta = Number(row[column]) - expected;
      if (Math.abs(delta) > FORMULA_TOLERANCE) {
        recomputeIssues.push(`${row.month} ${column} ${row[column]} vs ${expected}`);
      }
    }
  }
  record(
    dayCountIssues.length === 0,
    'monthly.days_counted',
    dayCountIssues.length === 0
      ? 'days_counted matches the daily rows in every month'
      : fmtList(dayCountIssues),
  );
  record(
    recomputeIssues.length === 0,
    'monthly.recompute',
    recomputeIssues.length === 0
      ? `monthly averages recompute from the daily rows within ${FORMULA_TOLERANCE} rupee`
      : `${recomputeIssues.length} monthly value(s) off: ${fmtList(recomputeIssues)}`,
  );

  const commitMessage =
    newest === null
      ? 'Daily data update'
      : `Daily data ${newest}${revised.length ? ` - revise ${revised.join(', ')}` : ''}`;

  return {
    results,
    errors: results.filter((result) => !result.ok),
    newest,
    revised,
    changedDates,
    commitMessage,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[key] = true;
    else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function main(argv) {
  const args = parseArgs(argv);
  const incoming = args.incoming ?? '.incoming';
  const repo = args.repo ?? '.';
  const today = typeof args.today === 'string' ? args.today : istToday();
  const readOrNull = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);

  const dailyPath = join(incoming, DAILY_FILE);
  const monthlyPath = join(incoming, MONTHLY_FILE);
  const dailyText = readOrNull(dailyPath);
  const monthlyText = readOrNull(monthlyPath);

  if (dailyText === null || monthlyText === null) {
    const missing = [dailyText === null ? dailyPath : null, monthlyText === null ? monthlyPath : null].filter(Boolean);
    for (const path of missing) console.error(`::error::download missing: ${path}`);
    console.error('gate failed: a downloaded file is missing, nothing will be committed');
    process.exit(1);
  }

  const report = validate({
    dailyText,
    monthlyText,
    headDailyText: readOrNull(join(repo, DAILY_FILE)),
    headMonthlyText: readOrNull(join(repo, MONTHLY_FILE)),
    today,
  });

  for (const result of report.results) {
    console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.code}: ${result.message}`);
  }

  if (report.errors.length) {
    for (const error of report.errors) console.error(`::error::${error.code}: ${error.message}`);
    console.error(`gate failed: ${report.errors.length} check(s) failed, nothing will be committed`);
    process.exit(1);
  }

  console.log(
    `gate passed: newest ${report.newest}, ${report.changedDates.length} changed row(s), ${report.revised.length} revised row(s)`,
  );
  console.log(`commit message: ${report.commitMessage}`);

  const output = typeof args['github-output'] === 'string' ? args['github-output'] : process.env.GITHUB_OUTPUT;
  if (output && existsSync(output)) {
    appendFileSync(
      output,
      `newest=${report.newest}\nrevised=${report.revised.join(',')}\ncommit_message=${report.commitMessage}\n`,
    );
  }
}

if (process.argv[1] && process.argv[1].endsWith('validate-data.mjs')) {
  main(process.argv.slice(2));
}
