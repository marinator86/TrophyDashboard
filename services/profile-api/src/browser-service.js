import { once } from 'node:events';
import { createServer } from 'node:net';
import { withChromiumPipe } from './cdp.js';

const executable = process.env.CHROMIUM_PATH || 'chromium';
const port = Number(process.env.CHROMIUM_CDP_PORT || 9222);
const profileDirectory = process.env.CHROMIUM_PROFILE_DIR;
let active;

const server = createServer({ allowHalfOpen: true }, socket => {
  if (active) {
    socket.destroy();
    return;
  }
  const disconnect = new AbortController();
  active = socket;
  socket.once('end', () => disconnect.abort());
  socket.once('close', () => disconnect.abort());
  socket.on('error', () => socket.destroy());

  // Forward Chromium's NUL-delimited CDP frames unchanged over the private connection.
  withChromiumPipe(executable, async (input, output, signal) => {
    input.on('error', () => disconnect.abort());
    output.on('error', () => disconnect.abort());
    if (signal.aborted) return;
    socket.pipe(input, { end: false });
    output.pipe(socket, { end: false });
    await once(signal, 'abort');
    socket.unpipe(input);
    output.unpipe(socket);
  }, disconnect.signal, profileDirectory).catch(() => {
    if (!disconnect.signal.aborted) console.error('Chromium session failed.');
  }).finally(() => {
    active = undefined;
    socket.end();
  });
});

server.listen(port, '0.0.0.0', () => console.log(`Chromium CDP listening on internal port ${server.address().port}`));
function stop() {
  active?.destroy();
  server.close();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
