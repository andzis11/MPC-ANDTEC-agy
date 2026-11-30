const clients = new Set();

export function addSseClient(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: connected\ndata: ${JSON.stringify({ ts: new Date().toISOString() })}\n\n`);

  const keepalive = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      cleanup();
    }
  }, 15000);

  const client = { res, keepalive };
  clients.add(client);

  function cleanup() {
    clearInterval(keepalive);
    clients.delete(client);
  }

  req.on('close', cleanup);
  req.on('error', cleanup);
  return cleanup;
}

export function broadcast(event, data) {
  if (clients.size === 0) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) {
    try {
      client.res.write(payload);
    } catch {
      clearInterval(client.keepalive);
      clients.delete(client);
    }
  }
}

export function getClientCount() {
  return clients.size;
}
