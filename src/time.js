'use strict';
const TZ = 'Europe/Prague';

const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Dnešní datum v Praze jako 'YYYY-MM-DD'. */
function pragueToday(now = new Date()) {
  return dateFmt.format(now);
}

function isValidMonth(ym) {
  return typeof ym === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(ym);
}

function parseMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return { y, m };
}

function fmtMonth(y, m) {
  return `${y}-${String(m).padStart(2, '0')}`;
}

function addMonths(ym, n) {
  const { y, m } = parseMonth(ym);
  const idx = y * 12 + (m - 1) + n;
  return fmtMonth(Math.floor(idx / 12), (idx % 12) + 1);
}

function daysInMonth(ym) {
  const { y, m } = parseMonth(ym);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 0 = pondělí … 6 = neděle */
function weekdayIndex(ym, day) {
  const { y, m } = parseMonth(ym);
  return (new Date(Date.UTC(y, m - 1, day)).getUTCDay() + 6) % 7;
}

function currentMonth(now = new Date()) {
  return pragueToday(now).slice(0, 7);
}

/**
 * Okno volby: měsíc M+1 je otevřen od 1. do 7. dne měsíce M (Europe/Prague).
 * overrides = seznam měsíců ručně otevřených adminem.
 */
function windowStatus(ym, overrides = [], now = new Date()) {
  const prev = addMonths(ym, -1);
  const opensOn = `${prev}-01`;
  const closesOn = `${prev}-07`;
  const today = pragueToday(now);
  if (overrides.includes(ym)) return { state: 'open', override: true, opensOn, closesOn };
  if (today < opensOn) return { state: 'notyet', override: false, opensOn, closesOn };
  if (today <= closesOn) return { state: 'open', override: false, opensOn, closesOn };
  return { state: 'closed', override: false, opensOn, closesOn };
}

function timeToMin(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ''));
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

module.exports = { TZ, pragueToday, isValidMonth, addMonths, daysInMonth, weekdayIndex, currentMonth, windowStatus, timeToMin };
