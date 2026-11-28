# brave-cdp-ctl

Direct Brave control over the Chrome DevTools Protocol. **No MCP server, no
dependencies** — only Node ≥ 22 (built-in `WebSocket` and `fetch`).

## Why this exists

While automating a Cisco NetAcad quiz, the OpenCode MCP catalog kept dropping
mid-task: calls to `tools["brave-devtools"].*` sometimes went through and
sometimes did not. This library talks to Brave directly over TCP/WebSocket, so it
does not depend on MCP at all.

The built-in OpenCode `browser` is not used either: it starts its own clean
profile, while the point is to drive your **signed-in** browser.

## Setup

Brave must run with remote debugging enabled:

```
brave://inspect/#remote-debugging  →  Allow remote debugging
```

The port is read from
`~/.config/BraveSoftware/Brave-Browser/DevToolsActivePort` (line 1 = port,
line 2 = `/devtools/browser/<guid>`). Brave rewrites that file after a restart
with a new GUID; the library reads it fresh every time, so it reconnects on its
own.

## Commands

```bash
node bin/brave-ctl.js pages                       # open pages
node bin/brave-ctl.js eval "document.title"       # evaluate on the first page
node bin/brave-ctl.js --url netacad eval "1+1"    # pick a page by URL regex

node bin/brave-ctl.js find button "Next"          # find an element (shadow DOM + iframes)
node bin/brave-ctl.js click button "Next"         # real input event
node bin/brave-ctl.js clickx "document.querySelector('#go')"
node bin/brave-ctl.js key Enter
node bin/brave-ctl.js nav https://example.com
node bin/brave-ctl.js shot out.png
node bin/brave-ctl.js net adapt-backend           # network requests, filtered
node bin/brave-ctl.js console ERR                 # console errors
```

Options: `--url <regex>` selects the page, `--port <n>` overrides the DevTools
port.

## Why real clicks, not `.click()`

NetAcad and most modern SPAs listen for events with `isTrusted`. A synthetic
`element.click()` from `Runtime.evaluate` **does not reach the application
model**: it looks like the click happened, but the model is unchanged and no
request is sent. `Page.clickExpr()` and `Page.clickPoint()` dispatch real
`Input.dispatchMouseEvent` events instead.

## Structure

```
lib/cdp.js       low-level CDP client (WS, request/response routing)
lib/browser.js   Page/Browser: attach, eval, click, waitFor, screenshot, network/console
bin/brave-ctl.js CLI
```

## Limits

- The CLI messages are in Czech; the library API is plain English.
- No dependency means no Playwright niceties: no auto-waiting, no selectors
  engine, no tracing. `find`/`click` walk the DOM and shadow roots by text.
- Brave only (the DevToolsActivePort path is Brave-specific).

## Licence

MIT.
