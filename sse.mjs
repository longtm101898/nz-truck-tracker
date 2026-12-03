export class SseClients {
  #clients = new Set();

  get size() { return this.#clients.size; }

  add(res) {
    const drop = () => this.#clients.delete(res);
    res.once('close', drop);
    res.once('error', drop);
    this.#clients.add(res);
  }

  send(res, chunk) {
    if (res.write(chunk)) return;
    this.#clients.delete(res);
    res.destroy();
  }

  broadcast(chunk) {
    for (const res of this.#clients) this.send(res, chunk);
  }

  end() {
    for (const res of this.#clients) res.end();
    this.#clients.clear();
  }
}
