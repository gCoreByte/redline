'use strict';

const DAY = 24 * 60 * 60 * 1000;

function daysUntil(date, now = new Date()) {
  return Math.round((new Date(date) - now) / DAY);
}

function formatDue(date, now = new Date()) {
  if (!date) return '';
  const days = daysUntil(date, now);
  if (days < 0) return `Overdue by ${-days} day${days === -1 ? '' : 's'}`;
  if (days === 0) return 'Due today';
  return `Due in ${days} day${days === 1 ? '' : 's'}`;
}

module.exports = { daysUntil, formatDue };
