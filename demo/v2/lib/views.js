'use strict';

const { formatDue } = require('./format');
const { isOverdue, PRIORITIES } = require('./tasks');

const LABELS = { todo: 'To do', doing: 'In progress', done: 'Done' };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function layout(title, body, user) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${esc(title)} · Orbit</title>
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header class="top">
    <a class="logo" href="/">Orbit</a>
    <nav><a href="/">Board</a><a href="/settings">Settings</a></nav>
    <span class="who">${user ? esc(user.name) : '<a href="/login">Sign in</a>'}</span>
  </header>
  <main>${body}</main>
</body>
</html>`;
}

function badge(priority) {
  return `<span class="badge badge-${priority}">${priority}</span>`;
}

function card(task) {
  return `<a class="card${isOverdue(task) ? ' overdue' : ''}" href="/tasks/${task.id}">
    <span class="card-top">${badge(task.priority)}<span class="due">${formatDue(task.due)}</span></span>
    <span class="title">${esc(task.title)}</span>
    <span class="owner">${esc(task.owner)}</span>
  </a>`;
}

function board(columns, user) {
  const cols = columns.map((col) => `<section class="column">
    <h2>${LABELS[col.status]} <span class="count">${col.tasks.length}</span></h2>
    ${col.tasks.map(card).join('')}
  </section>`).join('');
  return layout('Board', `<h1>Board</h1><div class="board">${cols}</div>`, user);
}

function taskPage(task, user) {
  return layout(task.title, `<p><a href="/">← Board</a></p>
    <h1>${esc(task.title)}</h1>
    <dl class="facts"><dt>Status</dt><dd>${LABELS[task.status]}</dd><dt>Owner</dt><dd>${esc(task.owner)}</dd>
      <dt>Priority</dt><dd>${badge(task.priority)}</dd><dt>Due</dt><dd>${formatDue(task.due) || 'No due date'}</dd></dl>
    <form class="inline" method="post" action="/tasks/${task.id}/priority">
      <select name="priority">${PRIORITIES.map((p) => `<option${p === task.priority ? ' selected' : ''}>${p}</option>`).join('')}</select>
      <button>Change priority</button>
    </form>`, user);
}

function settings(user) {
  return layout('Settings', `<h1>Settings</h1>
    <div class="tabs"><a class="tab active" href="#profile">Profile</a><a class="tab" href="#notifications">Notifications</a><a class="tab" href="#workspace">Workspace</a></div>
    <form class="panel">
      <label>Name <input name="name" value="${esc(user.name)}"></label>
      <label>Email <input name="email" value="${esc(user.email)}"></label>
      <label><input type="checkbox" checked> Email me when a task is assigned to me</label>
      <label><input type="checkbox"> Email me a summary every Monday</label>
      <button>Save</button>
    </form>
    <section class="danger">
      <h2>Danger zone</h2>
      <button class="danger-button">Delete this workspace</button>
    </section>`, user);
}

function login(error) {
  return layout('Sign in', `<h1>Sign in</h1>
    <form class="panel" method="post" action="/login">
      ${error ? `<p class="error">${esc(error)}</p>` : ''}
      <label>Email <input name="email" type="email"></label>
      <label>Password <input name="password" type="password"></label>
      <button type="submit">Sign in</button>
    </form>`, null);
}

module.exports = { board, taskPage, settings, login, esc };
