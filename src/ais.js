// Client side of the AIS relay
export function connectAis(onVessels, onStatus) {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ais`;
  let retry = 2000;
  function open() {
    const ws = new WebSocket(url);
    ws.onopen = () => (retry = 2000);
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.type === 'vessels') onVessels(m.vessels);
      else if (m.type === 'status') onStatus(m);
    };
    ws.onclose = () => {
      onStatus({ state: 'offline', msg: 'AIS relay offline, so traffic is simulated. Retrying…' });
      setTimeout(open, retry);
      retry = Math.min(retry * 2, 30000);
    };
  }
  open();
}
