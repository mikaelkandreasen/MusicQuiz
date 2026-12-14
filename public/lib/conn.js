// WebSocket med automatisk genopkobling og tidsforskydning mod serverens ur.
export function connect({ code, role, token, onState, onError, onStatus, onMsg }) {
  let ws;
  let closed = false;
  let retry = 0;
  let timer;
  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      retry = 0;
      onStatus?.(true);
      ws.send(JSON.stringify({ t: 'hello', code, role, token }));
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'state') onState?.(m, m.now - Date.now());
      else if (m.t === 'error') {
        if (['no_room', 'bad_token', 'forbidden', 'not_paired'].includes(m.code)) closed = true;
        onError?.(m);
      } else if (onMsg) onMsg(m);
      else onError?.(m);
    };
    ws.onclose = () => {
      onStatus?.(false);
      if (closed) return;
      retry = Math.min(retry + 1, 6);
      timer = setTimeout(open, Math.min(1000 * 2 ** retry, 15000));
    };
  };
  open();
  return {
    send: (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); },
    close: () => { closed = true; clearTimeout(timer); ws.close(); },
  };
}
