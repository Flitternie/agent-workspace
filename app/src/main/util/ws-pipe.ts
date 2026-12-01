// A WebSocket client over a child process's stdio, seen as a process that speaks newline-delimited JSON.
// Codex's app-server daemon listens on a Unix socket speaking WebSocket; `codex app-server proxy` (run over SSH)
// pipes that socket to its stdio. This wraps such a process so the app-server client reads and writes JSON lines
// as with a `codex app-server` of its own: each line written is sent as one text frame, each text frame received
// comes out as one line. Client frames are masked, pings answered, a close ends it.
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

function frame(op: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | op, 0x80 | n]) : n < 65536 ? Buffer.concat([Buffer.from([0x80 | op, 0x80 | 126]), Buffer.from([n >> 8, n & 0xff])]) : (() => {
    const b = Buffer.alloc(10);
    b[0] = 0x80 | op;
    b[1] = 0x80 | 127;
    b.writeBigUInt64BE(BigInt(n), 2);
    return b;
  })();
  const body = Buffer.alloc(n);
  for (let i = 0; i < n; i++) body[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([head, mask, body]);
}

export function wsPipe(proc: ChildProcessWithoutNullStreams): ChildProcessWithoutNullStreams {
  const out = new PassThrough();
  const ee = new EventEmitter() as EventEmitter & Record<string, unknown>;
  let open = false;
  let handshake = Buffer.alloc(0);
  let buf = Buffer.alloc(0);
  let pending: string[] = [];
  let fragments: Buffer[] = [];
  const sendText = (text: string) => proc.stdin.write(frame(0x1, Buffer.from(text)));
  proc.stdin.write(`GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);

  const readFrames = () => {
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const op = buf[0] & 0x0f;
      let n = buf[1] & 0x7f;
      let at = 2;
      if (n === 126) {
        if (buf.length < 4) return;
        n = buf.readUInt16BE(2);
        at = 4;
      } else if (n === 127) {
        if (buf.length < 10) return;
        n = Number(buf.readBigUInt64BE(2));
        at = 10;
      }
      const masked = (buf[1] & 0x80) !== 0;
      const maskAt = at;
      if (masked) at += 4;
      if (buf.length < at + n) return;
      let payload = buf.subarray(at, at + n);
      if (masked) payload = Buffer.from(payload.map((b, i) => b ^ buf[maskAt + (i % 4)]));
      buf = buf.subarray(at + n);
      if (op === 0x9) proc.stdin.write(frame(0xa, Buffer.from(payload)));
      else if (op === 0x8) {
        proc.stdin.write(frame(0x8, Buffer.alloc(0)));
        proc.kill();
      } else if (op === 0x1 || op === 0x0) {
        fragments.push(Buffer.from(payload));
        if (fin) {
          out.write(`${Buffer.concat(fragments).toString('utf8').replace(/\n/g, ' ')}\n`);
          fragments = [];
        }
      }
    }
  };

  proc.stdout.on('data', (d: Buffer) => {
    if (!open) {
      handshake = Buffer.concat([handshake, d]);
      const end = handshake.indexOf('\r\n\r\n');
      if (end < 0) return;
      const status = handshake.subarray(0, handshake.indexOf('\r\n')).toString();
      if (!/^HTTP\/1\.1 101/.test(status)) {
        ee.emit('error', new Error(`Codex app-server did not accept the connection (${status || 'no answer'}).`));
        proc.kill();
        return;
      }
      open = true;
      buf = handshake.subarray(end + 4);
      handshake = Buffer.alloc(0);
      for (const line of pending) sendText(line);
      pending = [];
      readFrames();
      return;
    }
    buf = Buffer.concat([buf, d]);
    readFrames();
  });

  let partial = '';
  const stdin = new Writable({
    write(chunk, _enc, done) {
      partial += chunk.toString();
      let nl: number;
      while ((nl = partial.indexOf('\n')) >= 0) {
        const line = partial.slice(0, nl);
        partial = partial.slice(nl + 1);
        if (!line.trim()) continue;
        if (open) sendText(line);
        else pending.push(line);
      }
      done();
    },
  });
  proc.stdin.on('error', (e) => stdin.emit('error', e));
  proc.on('exit', (code, signal) => {
    out.end();
    ee.emit('exit', code, signal);
  });
  proc.on('close', (code, signal) => ee.emit('close', code, signal));
  proc.on('error', (e) => ee.emit('error', e));
  Object.defineProperties(ee, {
    stdin: { value: stdin },
    stdout: { value: out },
    stderr: { value: proc.stderr },
    pid: { get: () => proc.pid },
    exitCode: { get: () => proc.exitCode },
    signalCode: { get: () => proc.signalCode },
    kill: { value: (signal?: NodeJS.Signals) => proc.kill(signal) },
  });
  return ee as unknown as ChildProcessWithoutNullStreams;
}
