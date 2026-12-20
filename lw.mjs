// lw: drive the user's running LibreWolf through the claudebrowser extension and its native host.
import { writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const socketPath = join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), 'claudebrowser.sock');
const maximumCharacters = Number(process.env.LW_MAX ?? 8000);
const timeoutSeconds = 60;
const [command, ...args] = process.argv.slice(2);

const usage = `usage: lw <command>
  tabs [filter]               list tabs: <id> <url> <title>
  open <url>                  open url in a new background tab, print its id
  go <tab> <url>              navigate a tab
  close <tab>                 close a tab
  snap <tab> [filter]         numbered interactive elements, for click/type
  text <tab> [css]            visible text of the page or element
  query <tab> <css> [attr]    text (or a property/attribute) of each match, one per line; waits up to 10s
  click <tab> <ref>           click a snap ref
  type <tab> <ref> <text>     replace a snap ref's text
  key <tab> <key>             press a key (Enter submits the focused input's form)
  shot <tab> <file.png>       screenshot of the tab, even in the background
<tab> is a tab id, or a substring of exactly one tab's url. Only http(s) tabs; login pages are refused. Env: LW_MAX output characters (8000).`;

const commands = ['tabs', 'open', 'go', 'close', 'snap', 'text', 'click', 'type', 'key', 'query', 'shot'];

const request = (command, args) =>
  new Promise((resolve, reject) => {
    let response = '';
    const socket = connect(socketPath, () => socket.write(`${JSON.stringify({ command, args })}\n`));
    socket.setTimeout(timeoutSeconds * 1000, () => {
      socket.destroy();
      reject(new Error(`no reply within ${timeoutSeconds}s`));
    });
    socket.setEncoding('utf8');
    socket.on('data', chunk => (response += chunk));
    socket.on('end', () => {
      try {
        resolve(JSON.parse(response));
      } catch {
        reject(new Error('the extension disconnected without replying'));
      }
    });
    const reasons = {
      ENOENT: 'claudebrowser is off: LibreWolf is closed, or its claudebrowser toolbar button is off',
      ECONNREFUSED: 'claudebrowser is off: LibreWolf is closed, or its claudebrowser toolbar button is off',
      EPERM: 'the sandbox blocked the socket: run lw as one bare call, with no cd, pipe, ;, && or redirect',
    };
    socket.on('error', error => reject(reasons[error.code] ? new Error(reasons[error.code]) : error));
  });

const truncate = text =>
  text.length > maximumCharacters
    ? `${text.slice(0, maximumCharacters)}\n… ${text.length - maximumCharacters} more characters (narrow with a filter or css)`
    : text;

if (!commands.includes(command) || (command === 'shot' && args.length < 2)) {
  console.error(usage);
  process.exit(2);
}

try {
  const [tab, file] = args;
  const { result, error } = await request(command, command === 'shot' ? [tab] : args);
  if (error) throw new Error(error);
  if (command === 'shot') writeFileSync(file, Buffer.from(result, 'base64'));
  console.log(command === 'shot' ? file : truncate(result));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
