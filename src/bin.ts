#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { type IO, run } from './cli.js';
import { t } from './i18n.js';
import { patientFetch, trustingFetch } from './trust.js';

globalThis.fetch = trustingFetch(patientFetch(globalThis.fetch));

const isTTY = process.stdin.isTTY === true && process.stdout.isTTY === true;
const io: IO = {
  cwd: process.cwd(),
  env: process.env,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  isTTY,
  secret: async (question) => {
    if (process.stdin.isTTY !== true) return text(process.stdin);
    process.stderr.write(question);
    const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() });
    const rl = createInterface({ input: process.stdin, output: nowhere, terminal: true });
    try {
      return await rl.question('');
    } finally {
      rl.close();
      process.stderr.write('\n');
    }
  },
};
if (isTTY) {
  io.ask = async (question) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(question);
    } finally {
      rl.close();
    }
  };
}

run(process.argv.slice(2), io).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(
      t('Internal error: {0}\n', [e instanceof Error ? (e.stack ?? e.message) : String(e)]),
    );
    process.exitCode = 1;
  },
);
