'use strict';
// Vysse urovne nad CDP: nalezi stranku podle URL, evaluuje JS (vcetne
// pristupu do iframe a shadow DOM), kliká pres realne vstupni udalosti.

const { CDPSession, detectPort } = require('./cdp.js');

class Page {
  constructor(session, sessionId) {
    this.cdp = session;
    this.sessionId = sessionId;
    this.requests = [];   // posledni sitove pozadavky (po Page.enable)
    this.console = [];    // posledni zpravy z konzole
    this.#listen();
  }

  #listen() {
    this.cdp.onEvent((msg) => {
      if (msg.sessionId !== this.sessionId) return;
      const p = msg.params || {};
      switch (msg.method) {
        case 'Network.responseReceived':
          this.requests.push({
            url: p.response.url,
            status: p.response.status,
            type: p.type,
            time: Date.now(),
          });
          if (this.requests.length > 400) this.requests.shift();
          break;
        case 'Network.loadingFailed':
          this.requests.push({ url: p.errorText, status: 'FAILED', type: p.type, time: Date.now() });
          break;
        case 'Runtime.consoleAPICalled':
          this.console.push({
            level: p.type,
            text: (p.args || []).map((a) => a.value ?? a.description ?? a.type).join(' '),
            time: Date.now(),
          });
          if (this.console.length > 300) this.console.shift();
          break;
      }
    });
  }

  // expression: libovolny vyraz; vraci { value, exceptionDetails }
  async eval(expression, { awaitPromise = true, returnByValue = true } = {}) {
    const r = await this.cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue,
      allowUnsafeEvalBlockedByCSP: false,
    }, this.sessionId);
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(`eval: ${d.exception?.description || d.text}`);
    }
    return r.result?.value;
  }

  // Obal vyrazu do async IIFE, aby sel pouzit await a vsechny hodnoty dosly returnByValue.
  async evalFn(body) {
    return this.eval(`(async()=>{${body}})()`);
  }

  async navigate(url) {
    await this.cdp.send('Page.navigate', { url }, this.sessionId);
    await this.#waitForLoad();
  }

  async #waitForLoad() {
    for (let i = 0; i < 60; i++) {
      const st = await this.eval('document.readyState').catch(() => null);
      if (st === 'complete' || st === 'interactive') return;
      await sleep(100);
    }
  }

  async enable() {
    await Promise.all([
      this.cdp.send('Page.enable', {}, this.sessionId),
      this.cdp.send('Runtime.enable', {}, this.sessionId),
      this.cdp.send('Network.enable', {}, this.sessionId),
    ]);
  }

  // Klikne na element, ktery vyrazi `expr` vrati (musi vratit element nebo rect).
  // Pouziva realne Input udalosti - jediny zpusob, jak se do modelu aplikace
  // spolehlive propise uzivateluv vyber (synthetic .click() casto neprojde).
  async clickExpr(expr) {
    const rect = await this.eval(`(()=>{
      const el = (${expr});
      if (!el) return null;
      if (el.scrollIntoView) el.scrollIntoView({block:'center', inline:'center', behavior:'instant'});
      const r = el.getBoundingClientRect();
      return {x: r.left, y: r.top, w: r.width, h: r.height};
    })()`);
    if (!rect || (!rect.w && !rect.h)) {
      // element muze byt schovany za rozmery 0 - zkus aspon stred jeho posledniho viditelneho predka
      throw new Error('klik: element nema viditelny rect (nenalezen nebo ma 0x0): ' + expr);
    }
    const x = Math.round(rect.x + rect.w / 2);
    const y = Math.round(rect.y + rect.h / 2);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, this.sessionId);
    }
    return { x, y };
  }

  // Najde element podle textu uvnitr libovolneho shadow rootu nebo iframe.
  // Vraci vyraz, ktery ten element opet dohleda (hodi se pro opakovany klik).
  async findByText(selector, text) {
    return this.eval(`(()=>{
      const want = ${JSON.stringify(text)};
      const norm = s => (s||'').replace(/\\s+/g,' ').trim().toLowerCase();
      const roots = [document];
      const seen = new Set();
      for (let i = 0; i < roots.length; i++) {
        const root = roots[i];
        let els = [];
        try { els = [...root.querySelectorAll('*')]; } catch { continue; }
        for (const el of els) {
          if (el.shadowRoot && !seen.has(el.shadowRoot)) { seen.add(el.shadowRoot); roots.push(el.shadowRoot); }
          if (el.tagName === 'IFRAME') { try { if (el.contentDocument) { seen.add(el.contentDocument); roots.push(el.contentDocument); } } catch {} }
        }
        for (const el of els) {
          if (el.tagName !== selector.toUpperCase()) continue;
          if (norm(el.textContent) === norm(want)) {
            el.scrollIntoView({block:'center', inline:'center', behavior:'instant'});
            const r = el.getBoundingClientRect();
            return {found:true, x:r.left, y:r.top, w:r.width, h:r.height, tag: el.tagName, cls: String(el.className||'').slice(0,80)};
          }
        }
      }
      return {found:false};
    })`);
  }

  async clickPoint(x, y) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.cdp.send('Input.dispatchMouseEvent', { type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }, this.sessionId);
    }
  }

  async key(key, code) {
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: code || key }, this.sessionId);
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: code || key }, this.sessionId);
  }

  async screenshot(filePath, { fullPage = false } = {}) {
    const r = await this.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage }, this.sessionId);
    require('node:fs').writeFileSync(filePath, Buffer.from(r.data, 'base64'));
    return filePath;
  }

  async waitFor(fnBody, { timeout = 15000, interval = 250 } = {}) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      last = await this.evalFn(fnBody).catch(() => undefined);
      if (last) return last;
      await sleep(interval);
    }
    throw new Error(`waitFor: podminka nesplnena do ${timeout}ms`);
  }
}

class Browser {
  constructor(cdp) { this.cdp = cdp; }

  static async connect(port) { return new Browser(await CDPSession.connect(port || detectPort())); }

  async targets() {
    const { targetInfos } = await this.cdp.send('Target.getTargets');
    return targetInfos.filter((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
  }

  // Pripoji se na prvni stranku, ktera sedi na urlPattern (regex string). Bez vzoru - prvni page.
  async attach(urlPattern) {
    const list = await this.targets();
    const re = urlPattern ? new RegExp(urlPattern) : null;
    const target = list.find((t) => (re ? re.test(t.url) : true));
    if (!target) {
      throw new Error(
        `Zadna stranka nesedi na ${urlPattern || '*'}.\nDostupne:\n` +
        list.map((t) => `  ${t.title}  ${t.url}`).join('\n')
      );
    }
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    const page = new Page(this.cdp, sessionId);
    await page.enable();
    return page;
  }

  close() { this.cdp.close(); }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

module.exports = { Browser, Page, sleep };
