import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL, ARRIVED, ARRIVING_SOON, NEEDS_ATTENTION, ON_THE_WAY, compareFleetEntries, fleetCategory, fleetEmptyState, fleetFilter } from '../public/fleet-priority.js';

test('fleet empty actions reflect search and filter independently only after the first snapshot', () => {
  for (const [searching, filter, clearSearch, resetFilter, message] of [
    [false, ALL, false, false, 'No trucks reported.'],
    [true, ALL, true, false, 'No trucks match your search.'],
    [false, ARRIVED, false, true, 'No trucks match this filter.'],
    [true, ARRIVED, true, true, 'No trucks match your search and filter.'],
  ]) assert.deepEqual(fleetEmptyState({ hasSnapshot: true, searching, filter }), { clearSearch, resetFilter, message });
  for (const [offline, message] of [[true, 'Vehicle data unavailable.'], [false, 'Waiting for the first vehicle update…']]) {
    assert.deepEqual(fleetEmptyState({ hasSnapshot: false, offline, searching: true, filter: ARRIVED }),
      { message, clearSearch: false, resetFilter: false });
  }
});

test('fleet priority puts stale fixes before arrival and requires finite, in-range ETA for arriving soon', () => {
  for (const [input, expected] of [
    [{ stale: true, arrived: true, remainS: 0 }, NEEDS_ATTENTION],
    [{ stale: true, arrived: false, remainS: 1800 }, NEEDS_ATTENTION],
    [{ stale: false, arrived: true, remainS: 0 }, ARRIVED],
    [{ stale: false, arrived: false, remainS: 0 }, ARRIVING_SOON],
    [{ stale: false, arrived: false, remainS: 1800 }, ARRIVING_SOON],
    [{ stale: false, arrived: false, remainS: 1800.01 }, ON_THE_WAY],
    ...[-1, NaN, Infinity, null, undefined].map(remainS => [{ remainS }, ON_THE_WAY]),
  ]) assert.equal(fleetCategory(input), expected);
});

test('fleet fixtures classify trucks and put the right truck first when opening each priority filter', () => {
  const fixtures = [
    ['AAA', 37, 20, true, false],
    ['CCC', 10, 1800, true, false],
    ['BBB', 10, 600, true, true],
    ['DDD', 50, 1190, false, false],
    ['EEE', 49, 900, false, false],
    ['FFF', 51, 900, false, false],
    ['GGG', 51, 1801, false, false],
    ['HHH', 52, 0, false, true],
  ].map(([plate, anchorAt, remainS, stale, arrived]) => ({
    s: { plate, anchorAt }, st: { remainS }, category: fleetCategory({ stale, arrived, remainS }),
  }));
  for (const [category, plates] of [
    [NEEDS_ATTENTION, ['BBB', 'CCC', 'AAA']],
    [ARRIVING_SOON, ['EEE', 'FFF', 'DDD']],
    [ON_THE_WAY, ['GGG']],
    [ARRIVED, ['HHH']],
  ]) {
    const group = fixtures.filter(entry => entry.category === category);
    group.sort((a, b) => compareFleetEntries(category, a, b));
    assert.deepEqual(group.map(({ s }) => s.plate), plates);
  }
});

test('fleet links only accept known filter values and otherwise show all trucks', () => {
  for (const filter of [ALL, NEEDS_ATTENTION, ARRIVING_SOON, ON_THE_WAY, ARRIVED]) {
    assert.equal(fleetFilter(`#fleet=${filter}`), filter);
  }
  for (const hash of ['', '#map', '#fleet=', '#fleet=unknown', '#fleet=%ZZ']) {
    assert.equal(fleetFilter(hash), ALL);
  }
});
