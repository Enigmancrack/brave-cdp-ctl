'use strict';
// Minimalni CDP klient. Zavislosti: zadne (Node >= 22 kvuli globalniho WebSocketu).
// Pripojuje se primo na browser-level DevTools endpoint, cili obejde jakykoliv MCP.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_PORT = 9222;
const PROFILE_DIR = path.join(os.homedir(), '.config', 'BraveSoftware', 'Brave-Browser');

function detectPort() {
  try {
    const lines = fs.readFileSync(path.join(PROFILE_DIR, 'DevToolsActivePort'), 'utf8')
      .split('\n').map((l) => l.trim()).filter(Boolean);
    const port = Number(lines[0]);
    if (Number.isInteger(port) && port > 0) return port;
  } catch { /* soubor nemusi byt */ }
  return DEFAULT_PORT;
}

class CDPSession {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Set();
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); }
      catch { return; }
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
        return;
      }
      for (const h of this.handlers) {
        try { h(msg); } catch { /* handler nesmi shodit cely dispatch */ }
      }
    });
    ws.addEventListener('close', () => this.#failAll(new Error('CDP spojeni zavreno')));
    ws.addEventListener('error', () => this.#failAll(new Error('CDP spojeni selhalo')));
  }

  #failAll(err) {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  static async connect(port) {
    const usePort = port || detectPort();

    // VZDY HTTP discovery - soubor DevToolsActivePort ma stale GUID po restartu
    // Retry loop: Brave muze jeste startovat
    let wsUrl;
    let lastErr;
    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        const res = await fetch(`http://127.0.0.1:${usePort}/json/version`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        wsUrl = (await res.json()).webSocketDebuggerUrl;
        break;
      } catch (e) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    if (!wsUrl) {
      throw new Error(
        `DevTools endpoint na 127.0.0.1:${usePort} nereaguje (${lastErr?.message}).\n` +
        `Brave musi bezet s povolenym vzdalenym ladnemim: brave://inspect/#remote-debugging -> Allow remote debugging.\n`
      );
    }

    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`WebSocket handshake timeout: ${wsUrl}`)), 8000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`WebSocket handshake selhal: ${wsUrl}`)); }, { once: true });
    });

    // Aktualizuj DevToolsActivePort soubor
    try {
      const wsPath = wsUrl.replace(/^ws:\/\/[^\/]+/, '');
      fs.writeFileSync(path.join(PROFILE_DIR, 'DevToolsActivePort'), `${usePort}\n${wsPath}\n`);
    } catch { /* zapis nemusel projit */ }

    return new CDPSession(ws);
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout po 30s: ${method}`));
      }, 30000);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify(payload));
    });
  }

  onEvent(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  close() {
    try { this.ws.close(); } catch { /* uz zavreno */ }
  }
}

module.exports = { CDPSession, detectPort };