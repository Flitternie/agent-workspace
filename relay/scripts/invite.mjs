#!/usr/bin/env node
// Invite codes for the remote access beta, in the relay's D1 database (through wrangler).
//
//   npm run invite -- create [--note "for Alice"] [--hosts 2] [--days 60] [--remote]
//   npm run invite -- list [--remote]
//   npm run invite -- revoke <code> [--remote]      (its computers are signed out at once)
//
// Without --remote it works on the local database `wrangler dev --local` uses.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const where = args.includes('--remote') ? '--remote' : '--local';
const sql = (command) =>
  JSON.parse(execFileSync('npx', ['wrangler', 'd1', 'execute', 'agent-workspace-relay', where, '--json', '--command', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }))[0]?.results ?? [];
const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

if (cmd === 'create') {
  // Easy to read out and type: groups of letters and digits without look-alikes.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  const code = [0, 4, 8].map((o) => [...bytes.subarray(o, o + 4)].map((b) => alphabet[b % alphabet.length]).join('')).join('-');
  const days = Number(flag('days', '0'));
  const expires = days > 0 ? Date.now() + days * 86_400_000 : null;
  sql(`INSERT INTO invites (code, note, max_hosts, expires_at, created_at) VALUES (${quote(code)}, ${quote(flag('note', ''))}, ${Number(flag('hosts', '2'))}, ${expires ?? 'NULL'}, ${Date.now()})`);
  console.log(code);
} else if (cmd === 'list') {
  const rows = sql(`SELECT i.code, i.note, i.max_hosts, i.expires_at, i.revoked, (SELECT COUNT(*) FROM hosts h WHERE h.invite = i.code AND h.revoked = 0) AS hosts FROM invites i ORDER BY i.created_at DESC`);
  for (const r of rows)
    console.log(`${r.code}  ${r.revoked ? 'revoked' : `${r.hosts}/${r.max_hosts} computers`}${r.expires_at ? `  until ${new Date(r.expires_at).toISOString().slice(0, 10)}` : ''}  ${r.note}`);
  if (!rows.length) console.log('No invite codes yet.');
} else if (cmd === 'revoke' && args[1]) {
  sql(`UPDATE invites SET revoked = 1 WHERE code = ${quote(args[1])}`);
  console.log(`Revoked ${args[1]}; its computers are signed out.`);
} else {
  console.log('Usage: npm run invite -- create [--note ...] [--hosts N] [--days N] [--remote] | list [--remote] | revoke <code> [--remote]');
  process.exit(1);
}
