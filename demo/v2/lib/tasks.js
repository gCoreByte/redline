'use strict';

const seed = require('../data/seed.json');

const STATUSES = ['todo', 'doing', 'done'];
const PRIORITIES = ['urgent', 'high', 'medium', 'low'];
const tasks = seed.tasks.map((t) => ({ ...t }));

function all() {
  return tasks;
}

function find(id) {
  return tasks.find((t) => t.id === Number(id)) || null;
}

function sortByPriority(list) {
  return list.sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority));
}

function isOverdue(task) {
  return Boolean(task.due) && task.status !== 'done' && new Date(task.due) < new Date();
}

function byStatus() {
  return STATUSES.map((status) => ({ status, tasks: sortByPriority(tasks.filter((t) => t.status === status)) }));
}

function setPriority(id, priority) {
  const task = find(id);
  task.priority = priority;
  return task;
}

module.exports = { STATUSES, PRIORITIES, all, find, byStatus, isOverdue, setPriority };
