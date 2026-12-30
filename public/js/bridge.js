import { Emitter } from './util.js';
export class Bridge extends Emitter {
  constructor() { super(); this.on_ = false; this.tries = 0; if (/^http:\/\/(localhost|127\.0\.0\.1)/.test(location.origin)) this.connect(); }
  get online() { return this.on_; }
  connect() {
    const ws = this.ws = new WebSocket(`ws://${location.host}/ws/studio`);
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.t === 'hello') { this.on_ = true; this.tries = 0; this.info = m; this.emit('online', true); } if (m.t === 'replaced') this.replaced = true; this.emit(m.t, m); };
    ws.onclose = () => { if (this.on_) { this.on_ = false; this.emit('online', false); } if (!this.replaced) setTimeout(() => this.connect(), Math.min(5000, 500 * 2 ** this.tries++)); };
  }
  send(m) { if (this.ws?.readyState === 1) { this.ws.send(JSON.stringify(m)); return true; } return false; }
  socket(path) { const w = new WebSocket(`ws://${location.host}${path}`); w.binaryType = 'arraybuffer'; return w; }
}
