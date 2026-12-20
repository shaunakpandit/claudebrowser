// Native messaging host for the claudebrowser extension. LibreWolf starts it, and it relays each lw request from a
// Unix socket that only this user can reach to the extension, then sends the reply back.
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const socketPath = join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), 'claudebrowser.sock');
const clients = new Map();
let nextId = 0;

// Native messaging frames are a 32-bit native-endian length, then that many bytes of JSON.
const send = message => {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]));
};

let buffered = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buffered = Buffer.concat([buffered, chunk]);
  while (buffered.length >= 4 && buffered.length >= 4 + buffered.readUInt32LE(0)) {
    const length = buffered.readUInt32LE(0);
    const { id, ...reply } = JSON.parse(buffered.subarray(4, 4 + length));
    buffered = buffered.subarray(4 + length);
    clients.get(id)?.end(JSON.stringify(reply));
    clients.delete(id);
  }
});

const shutdown = () => {
  rmSync(socketPath, { force: true });
  process.exit(0);
};
// The browser closes stdin when the extension disconnects or the browser quits.
process.stdin.on('end', shutdown);
process.stdout.on('error', shutdown);

const server = createServer(client => {
  let request = '';
  client.setEncoding('utf8');
  client.on('data', function collect(chunk) {
    request += chunk;
    if (!request.includes('\n')) return;
    client.off('data', collect);
    try {
      const { command, args } = JSON.parse(request);
      const id = ++nextId;
      clients.set(id, client);
      client.on('close', () => clients.delete(id));
      send({ id, command, args });
    } catch {
      client.end(JSON.stringify({ error: 'malformed request' }));
    }
  });
});

// A socket left behind by a crashed host would make listen fail.
rmSync(socketPath, { force: true });
server.listen(socketPath);
