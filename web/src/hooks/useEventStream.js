import { useEffect, useRef } from 'react';

export function useEventStream(handlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    let source = null;
    let closed = false;
    let retryTimer = null;

    const connect = () => {
      if (closed) return;
      source = new EventSource('/api/events');
      const events = [
        'connected',
        'metrics',
        'traffic',
        'traffic_cleared',
        'proxy_state',
        'oob_token',
        'oob_hit',
        'tool_status',
        'tool_output',
        'autopilot',
        'autopilot_trace',
        'agents_updated',
        'agent_step',
        'mcp_call',
        'findings_updated',
        'assets_updated',
        'workspaces_synced',
        'tasks_updated',
        'chat_message',
        'llm_usage',
        'alert',
      ];
      for (const ev of events) {
        source.addEventListener(ev, (e) => {
          let payload = null;
          try {
            payload = e.data ? JSON.parse(e.data) : null;
          } catch {
            payload = e.data;
          }
          handlersRef.current?.[ev]?.(payload);
        });
      }
      source.onerror = () => {
        source?.close();
        if (!closed) {
          retryTimer = setTimeout(connect, 2000);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      source?.close();
    };
  }, []);
}
