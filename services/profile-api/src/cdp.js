import { once } from 'node:events';

class DevToolsConnection {
  constructor(signal, write) {
    this.write = write;
    this.pending = new Map();
    this.nextId = 0;
    signal.addEventListener('abort', () => this.fail(signal.reason), { once: true });
  }

  send(method, params = {}) {
    if (this.error) return Promise.reject(this.error);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.write(JSON.stringify({ id, method, params }));
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  receive(encoded) {
    const message = JSON.parse(encoded);
    const request = this.pending.get(message.id);
    if (!request) return;
    this.pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  }

  fail(error) {
    this.error ??= error;
    for (const { reject } of this.pending.values()) reject(this.error);
    this.pending.clear();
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
