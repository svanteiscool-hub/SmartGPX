import WebSocket from 'ws';

const WS_URL =
  process.env.CDP_WS ??
  'ws://127.0.0.1:9222/devtools/page/6ABD6F73186D376BBFE7542D95F1EB8B';

type CdpMsg = { id?: number; method?: string; params?: any; result?: any };

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const ws = new WebSocket(WS_URL);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  let nextId = 1;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  const consoleLines: string[] = [];

  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw)) as CdpMsg;
    if (msg.id != null && pending.has(msg.id)) {
      const p = pending.get(msg.id)!;
      pending.delete(msg.id);
      p.resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const args = (msg.params?.args ?? [])
        .map((a: any) => a.value ?? a.description ?? JSON.stringify(a))
        .join(' ');
      consoleLines.push(`console.${msg.params?.type}: ${args}`);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      consoleLines.push(
        `exception: ${msg.params?.exceptionDetails?.text ?? ''} ${
          msg.params?.exceptionDetails?.exception?.description ?? ''
        }`,
      );
    }
  });

  function send(method: string, params: Record<string, unknown> = {}) {
    const id = nextId++;
    return new Promise<any>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`timeout ${method}`));
        }
      }, 15000);
    });
  }

  async function evalExpr(expression: string) {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result?.exceptionDetails) {
      return {
        error:
          result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      };
    }
    return result?.result?.value;
  }

  await send('Runtime.enable');
  await send('Log.enable').catch(() => null);

  const before = await evalExpr(`({
    crumbs: (() => { try { return JSON.parse(localStorage.getItem('smartgpx-crumbs')||'[]') } catch { return [] } })(),
    crash: (() => { try { return JSON.parse(localStorage.getItem('smartgpx-last-crash')||'null') } catch { return null } })(),
    screen: document.body?.innerText?.slice(0, 400) ?? '',
    canvas: !!document.querySelector('canvas.maplibregl-canvas'),
    canvasSize: (() => {
      const c = document.querySelector('canvas.maplibregl-canvas');
      return c ? { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight } : null;
    })(),
  })`);
  console.log('BEFORE', JSON.stringify(before, null, 2));

  // Hook webgl lost
  await evalExpr(`(() => {
    window.__probe = { lost: false, errors: [] };
    window.addEventListener('error', (e) => window.__probe.errors.push(String(e.message||e)));
    window.addEventListener('unhandledrejection', (e) => window.__probe.errors.push('rejection:'+String(e.reason)));
    const c = document.querySelector('canvas.maplibregl-canvas');
    if (c) {
      c.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        window.__probe.lost = true;
        window.__probe.errors.push('webglcontextlost');
      }, true);
    }
    return 'hooks-ok';
  })()`);

  // Try to click the forward / play simulation control if present.
  const clickPlay = await evalExpr(`(() => {
    const buttons = [...document.querySelectorAll('button')];
    const labels = buttons.map(b => ({
      text: (b.getAttribute('aria-label')||b.textContent||'').trim().slice(0,80),
      className: b.className,
    }));
    const play = buttons.find(b => /play simulation forward|play forward|forwards/i.test(
      (b.getAttribute('aria-label')||'') + ' ' + (b.className||'')
    )) || buttons.find(b => b.querySelector('img[src*=\"forwards\"]'))
      || buttons.find(b => /Play|Forward/i.test(b.getAttribute('aria-label')||''));
    if (play) { play.click(); return { clicked: true, label: play.getAttribute('aria-label')||play.className }; }
    // Fallback: start sim from settings path if exposed
    return { clicked: false, labels: labels.slice(0, 40) };
  })()`);
  console.log('CLICK_PLAY', JSON.stringify(clickPlay, null, 2));

  // If not on sim UI, try Start Simulation via settings navigation.
  if (!clickPlay?.clicked) {
    const startSim = await evalExpr(`(() => {
      const buttons = [...document.querySelectorAll('button')];
      const home = buttons.find(b => /Home/i.test(b.textContent||''));
      if (home) home.click();
      return 'went-home';
    })()`);
    console.log('NAV', startSim);
    await sleep(800);
    await evalExpr(`(() => {
      const buttons = [...document.querySelectorAll('button')];
      const settings = buttons.find(b => /Settings/i.test(b.getAttribute('aria-label')||'') || b.className.includes('ui-icon-button'));
      if (settings) settings.click();
      return 'settings';
    })()`);
    await sleep(800);
    const toggled = await evalExpr(`(() => {
      const buttons = [...document.querySelectorAll('button')];
      const start = buttons.find(b => /Start Simulation|Stop Simulation/i.test(b.textContent||''));
      if (!start) return { ok:false, texts: buttons.map(b=>b.textContent?.trim()).filter(Boolean).slice(0,30) };
      start.click();
      return { ok:true, text: start.textContent?.trim() };
    })()`);
    console.log('START_SIM', JSON.stringify(toggled, null, 2));
    await sleep(2500);
    const clickPlay2 = await evalExpr(`(() => {
      const buttons = [...document.querySelectorAll('button')];
      const play = buttons.find(b => b.querySelector('img[src*=\"forwards\"]'))
        || buttons.find(b => /forward/i.test(b.getAttribute('aria-label')||''));
      if (play) { play.click(); return { clicked:true, label: play.getAttribute('aria-label')||play.className }; }
      return { clicked:false, labels: buttons.map(b => b.getAttribute('aria-label')||b.textContent?.trim()).filter(Boolean).slice(0,40) };
    })()`);
    console.log('CLICK_PLAY2', JSON.stringify(clickPlay2, null, 2));
  }

  await sleep(4000);

  const after = await evalExpr(`({
    probe: window.__probe || null,
    crumbs: (() => { try { return JSON.parse(localStorage.getItem('smartgpx-crumbs')||'[]') } catch { return [] } })(),
    crash: (() => { try { return JSON.parse(localStorage.getItem('smartgpx-last-crash')||'null') } catch { return null } })(),
    screen: document.body?.innerText?.slice(0, 500) ?? '',
    canvas: !!document.querySelector('canvas.maplibregl-canvas'),
    canvasSize: (() => {
      const c = document.querySelector('canvas.maplibregl-canvas');
      return c ? { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight } : null;
    })(),
    rootChildren: document.getElementById('root')?.childElementCount ?? -1,
  })`);
  console.log('AFTER', JSON.stringify(after, null, 2));
  console.log('CONSOLE', consoleLines.slice(-30));
  ws.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
