import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadEnvFiles, parseEnvText } from '../server/env-file.mjs';

test('the .env reader handles comments, quotes, export, blanks and inline comments', () => {
  const values = parseEnvText([
    '# a comment', '', 'PLAIN=value', 'export EXPORTED=yes', 'QUOTED="a value with spaces"', "SINGLE='x=y'",
    'EMPTY=""', 'INLINE=abc # not part of it', 'WEIRD LINE', 'BAD-KEY=1', 'EQUALS=a=b',
  ].join('\n'));
  assert.deepEqual(values, { PLAIN: 'value', EXPORTED: 'yes', QUOTED: 'a value with spaces', SINGLE: 'x=y', EMPTY: '', INLINE: 'abc', EQUALS: 'a=b' });
});

test('later .env files override earlier ones and missing files are fine', () => {
  const files = { '.env': 'A=1\nB=1', '.env.local': 'B=2' };
  const read = (path) => { const name = path.split(/[\\/]/).pop(); if (!(name in files)) throw Object.assign(new Error('no'), { code: 'ENOENT' }); return files[name]; };
  assert.deepEqual(loadEnvFiles('/app', read), { A: '1', B: '2' });
  assert.deepEqual(loadEnvFiles('/app', () => { throw Object.assign(new Error('no'), { code: 'ENOENT' }); }), {});
  assert.throws(() => loadEnvFiles('/app', () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); }), /denied/, 'unreadable files are reported, not ignored');
});
