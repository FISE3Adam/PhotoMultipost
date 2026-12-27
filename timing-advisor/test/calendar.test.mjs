import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calendarEffect, isHoliday } from '../src/calendar.mjs';

test('jours fériés français, fixes et mobiles', () => {
  // dates officielles : service-public.fr
  const known = {
    2026: ['01-01', '04-06', '05-01', '05-08', '05-14', '05-25', '07-14', '08-15', '11-01', '11-11', '12-25'],
    2027: ['01-01', '03-29', '05-01', '05-06', '05-08', '05-17', '07-14', '08-15', '11-01', '11-11', '12-25'],
  };
  for (const [year, expected] of Object.entries(known)) {
    const found = [];
    for (let at = Date.UTC(year, 0, 1); at < Date.UTC(Number(year) + 1, 0, 1); at += 86_400_000) {
      const date = new Date(at).toISOString().slice(0, 10);
      if (isHoliday(date)) found.push(date.slice(5));
    }
    assert.deepEqual(found, expected);
  }
});

test('le jour est celui du public, pas celui du serveur', () => {
  // 31 décembre, 23 h 30 UTC : déjà le 1er janvier à Paris
  assert.equal(calendarEffect(Date.parse('2026-12-31T23:30:00Z'), 4, 'Europe/Paris').event, 'holiday');
  assert.equal(calendarEffect(Date.parse('2026-12-31T22:30:00Z'), 3, 'Europe/Paris').event, 'season');
  assert.equal(calendarEffect(Date.parse('2026-08-12T10:00:00Z'), 2, 'Europe/Paris').share, 0.5);
  assert.equal(calendarEffect(Date.parse('2026-09-02T10:00:00Z'), 2, 'Europe/Paris').share, 0);
  assert.equal(calendarEffect(Date.parse('2026-12-31T23:30:00Z'), 4, 'Asia/Tokyo').event, null);
});
