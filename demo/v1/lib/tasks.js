'use strict';

const seed = require('../data/seed.json');

const STATUSES = ['todo', 'doing', 'done'];
const tasks = seed.tasks.map((t) => ({ ...t }));

function all() {
  return tasks;
}

function find(id) {
  return tasks.find((t) => t.id === Number(id)) || null;
}

function byStatus() {
  return STATUSES.map((status) => ({ status, tasks: tasks.filter((t) => t.status === status) }));
}

module.exports = { STATUSES, all, find, byStatus };
