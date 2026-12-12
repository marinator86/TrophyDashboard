import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

class DevToolsConnection extends EventEmitter {
  constructor(signal, write) {
    super();
    this.signal = signal;
    this.write = write;
    this.pending = new Map();
    this.nextId = 0;
    signal.addEventListener('abort', () => this.fail(signal.reason), { once: true });
  }

  send(method, params = {}, sessionId) {
    if (this.error) return Promise.reject(this.error);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.write(JSON.stringify({ id, method, params, sessionId }));
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  receive(encoded) {
    const message = JSON.parse(encoded);
    if (message.method) {
      this.emit(message.method, message.params, message.sessionId);
    } else {
      const request = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) request?.reject(new Error(message.error.message));
      else request?.resolve(message.result);
    }
  }

  fail(error) {
    this.error ??= error;
    for (const { reject } of this.pending.values()) reject(this.error);
    this.pending.clear();
  }
}

function connectPipe(input, output, signal) {
  const client = new DevToolsConnection(signal, message => input.write(`${message}\0`));
  let buffer = '';
  output.setEncoding('utf8');
  output.on('data', chunk => {
    const messages = (buffer + chunk).split('\0');
    buffer = messages.pop();
    for (const message of messages) client.receive(message);
  });
  output.on('error', error => client.fail(error));
  if (input !== output) input.on('error', error => client.fail(error));
  return client;
}

export async function withChromiumPipe(executable, run, cancel = new AbortController().signal, profileDirectory) {
  if (profileDirectory) await mkdir(profileDirectory, { recursive: true, mode: 0o700 });
  const directory = profileDirectory || await mkdtemp(join(tmpdir(), 'trophy-cdp-'));
  const exit = new AbortController();
  const signal = AbortSignal.any([cancel, exit.signal, AbortSignal.timeout(12000)]);
  const browser = spawn(executable, [
    '--headless', '--remote-debugging-pipe', '--no-first-run', '--disable-background-networking',
    `--user-data-dir=${directory}`, 'about:blank',
  ], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    // Keep service credentials out of the browser process environment.
    env: Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'SystemRoot']
      .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])),
  });
  browser.once('error', error => exit.abort(error));
  const closed = new Promise(resolve => browser.once('close', () => {
    exit.abort(new Error('Chromium closed the DevTools pipe.'));
    resolve();
  }));
  try {
    signal.throwIfAborted();
    return await run(browser.stdio[3], browser.stdio[4], signal);
  } finally {
    if (browser.pid && browser.exitCode === null && browser.signalCode === null) {
      const input = browser.stdio[3];
      if (profileDirectory && !input.destroyed) {
        // A graceful shutdown lets Chromium flush its persistent profile data.
        input.once('error', () => browser.kill());
        input.write('{"id":2147483647,"method":"Browser.close"}\0');
      } else {
        browser.kill();
      }
    }
    const forceStop = setTimeout(() => browser.kill('SIGKILL'), 1500);
    await closed;
    clearTimeout(forceStop);
    if (!profileDirectory) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function withChromium(executable, run) {
  return withChromiumPipe(executable, (input, output, signal) => run(connectPipe(input, output, signal)));
}

export async function withRemoteChromium(endpoint, run) {
  const disconnect = new AbortController();
  const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(12000)]);
  const socket = createConnection(endpoint);
  const closed = new Promise(resolve => socket.once('close', () => {
    disconnect.abort(new Error('The CDP connection closed.'));
    resolve();
  }));
  const client = connectPipe(socket, socket, signal);
  try {
    return await run(client);
  } finally {
    // Let the browser container finish cleaning up before the API starts another lookup.
    const forceClose = setTimeout(() => socket.destroy(), 2200);
    socket.end();
    await closed;
    clearTimeout(forceClose);
  }
}

export async function withWebSocketCDP(url, run) {
  const disconnect = new AbortController();
  const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(6000)]);
  const socket = new WebSocket(url);
  socket.addEventListener('error', () => disconnect.abort(new Error('The CDP connection failed.')));
  socket.addEventListener('close', () => disconnect.abort(new Error('The CDP connection closed.')));
  try {
    await once(socket, 'open', { signal });
    const client = new DevToolsConnection(signal, message => socket.send(message));
    socket.addEventListener('message', event => client.receive(event.data));
    return await run(client);
  } finally {
    socket.close();
  }
}
