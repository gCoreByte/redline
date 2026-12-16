#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(process.env.REDLINE_HOME, 'fake-keychain.json');
const read = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {});
const write = (data) => fs.writeFileSync(FILE, JSON.stringify(data));
const opt = (args, flag) => args[args.indexOf(flag) + 1];

function main(args) {
  const items = read();
  const key = `${opt(args, '-s')}/${opt(args, '-a')}`;
  if (args[0] === 'add-generic-password') {
    if (!/^[0-9a-f]+$/.test(opt(args, '-X'))) return 2;
    items[key] = Buffer.from(opt(args, '-X'), 'hex').toString('utf8');
    write(items);
    return 0;
  }
  if (!(key in items)) {
    process.stderr.write('security: The specified item could not be found in the keychain.\n');
    return 44;
  }
  if (args[0] === 'find-generic-password') process.stdout.write(`${items[key]}\n`);
  if (args[0] === 'delete-generic-password') {
    delete items[key];
    write(items);
  }
  return 0;
}

const argv = process.argv.slice(2);
if (argv[0] === '-i') {
  const lines = fs.readFileSync(0, 'utf8').split('\n').filter(Boolean);
  process.exitCode = lines.map((line) => main(line.split(' '))).find((code) => code !== 0) || 0;
} else {
  process.exitCode = main(argv);
}
