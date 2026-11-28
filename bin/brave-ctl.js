#!/usr/bin/env node
'use strict';
// brave-ctl - primo ovladani Brave pres CDP (zadny MCP server, zadne zavislosti).
//
//   brave-ctl pages                      vypis stranek
//   brave-ctl eval "<vyraz>"             evaluace v pripojene strance
//   brave-ctl find <tag> <text>          najit element podle textu (prochazi shadow DOM)
//   brave-ctl click <tag> <text>         kliknout na element podle textu
//   brave-ctl clickx "<vyraz elementu>"  kliknout na vysledek vyrazu
//   brave-ctl key <klavesa>              poslat klavesu (napr. Enter, Tab, Escape)
//   brave-ctl nav <url>                  navigovat
//   brave-ctl shot [soubor.png]          screenshot
//   brave-ctl net [filtr]                posledni sitove pozadavky
//   brave-ctl console [filtr]            posledni zpravy z konzole
//
//   --url <regex>   vybrat stranku podle URL (jinak prvni page)
//   --port <cislo>  prepsat port DevTools

const path = require('node:path');
const { Browser, sleep } = require('../lib/browser.js');

function parseArgs() {
  const argv = process.argv.slice(2);
  const flags = new Set(['--url', '--port']);
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (flags.has(a)) out[a] = argv[++i];
    else if (a.startsWith('--')) out[a] = true;
    else out._.push(a);
  }
  return out;
}

async function main() {
  const args = parseArgs();
  const cmd = args._[0];
  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(require('node:fs').readFileSync(__filename, 'utf8').split('\n')
      .filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    return;
  }

  const browser = await Browser.connect(args['--port'] ? Number(args['--port']) : undefined);
  const page = await browser.attach(args['--url'] || 'chess.com');
  const rest = args._.slice(1);

  try {
    switch (cmd) {
      case 'pages': {
        const list = await browser.targets();
        for (const t of list) console.log(`${t.targetId.slice(0, 8)}  ${t.title}\n             ${t.url}`);
        break;
      }

      case 'eval':
        console.log(JSON.stringify(await page.eval(rest[0] ?? 'document.title'), null, 2));
        break;

      case 'find': {
        const r = await page.findByText(rest[0], rest.slice(1).join(' '));
        console.log(JSON.stringify(r, null, 2));
        break;
      }

      case 'click': {
        const r = await page.findByText(rest[0], rest.slice(1).join(' '));
        if (!r.found) throw new Error('element nenalezen');
        await sleep(80);
        const at = await page.clickPoint(r.x + r.w / 2, r.y + r.h / 2);
        console.log(`kliknuto na ${r.tag} "${rest.slice(1).join(' ')}" @ ${at.x},${at.y}`);
        break;
      }

      case 'clickx':
        console.log(await page.clickExpr(rest[0]));
        break;

      case 'key':
        await page.key(rest[0]);
        console.log(`odeslano: ${rest[0]}`);
        break;

      case 'nav':
        await page.navigate(rest[0]);
        console.log(`navigovano: ${rest[0]}`);
        break;

      case 'shot': {
        const file = rest[0] || `shot-${Date.now()}.png`;
        await page.screenshot(path.resolve(file));
        console.log(`screenshot: ${path.resolve(file)}`);
        break;
      }

      case 'net': {
        const f = rest[0] ? new RegExp(rest[0], 'i') : null;
        const rows = page.requests.filter((r) => !f || f.test(String(r.url)));
        for (const r of rows.slice(-40)) console.log(`${String(r.status).padEnd(4)} ${r.type || ''}  ${r.url}`);
        if (!rows.length) console.log('(zaznamen zadny pozadavek - stranku nejdriv naveguj pres tento CLI)');
        break;
      }

      case 'console': {
        const f = rest[0] ? new RegExp(rest[0], 'i') : null;
        const rows = page.console.filter((r) => !f || f.test(String(r.text)));
        for (const r of rows.slice(-40)) console.log(`[${r.level}] ${r.text}`);
        if (!rows.length) console.log('(zaznamen zadny vypis konzole)');
        break;
      }

      default:
        throw new Error(`neznamy prikaz: ${cmd} (zkus 'help')`);
    }
  } finally {
    browser.close();
  }
}

main().catch((e) => { console.error('CHYBA: ' + e.message); process.exit(1); });
