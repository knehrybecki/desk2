import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { RemotePushSubscription } from '@desk2/protocol';
import type { DeskTransport } from './transport';
import { readNotices, safeSubscription } from './ntfy';
import { emptyNtfy, loadNtfy, saveNtfy, saveNtfyEnabled, type NtfyState } from './ntfyStore';

export function useNtfy(transport: DeskTransport) {
  const host = transport.pushHostId || '';
  const [stored, setStored] = useState<NtfyState>(emptyNtfy);
  const state = useRef(stored); state.current = stored;
  const [ready, setReady] = useState(false);
  const [loadedHost, setLoadedHost] = useState<string | null>(null);
  const [subscription, setSubscription] = useState<RemotePushSubscription | null>(null);
  const [status, setStatus] = useState('');
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setReady(false); setLoadedHost(null); setSubscription(null); setStored(emptyNtfy()); setStatus('');
    if (transport.kind !== 'iroh' || !host) return;
    void loadNtfy(host).then(value => {
      if (current !== generation.current) return;
      setStored(value); setLoadedHost(host); setReady(true);
    }).catch(() => { if (current === generation.current) setStatus('NTFY_STORAGE'); });
    return () => { generation.current++; };
  }, [transport, host]);

  useEffect(() => {
    if (!ready || loadedHost !== host || !stored.enabled || !transport.pushSubscription || !host) return;
    let alive = true, busy = false;
    let abort: AbortController | null = null;
    const tick = async () => {
      if (!alive || busy || AppState.currentState !== 'active') return;
      busy = true;
      abort = new AbortController();
      const timeout = setTimeout(() => abort?.abort(), 8000);
      try {
        const raw = await transport.pushSubscription!();
        if (!alive || abort.signal.aborted) return;
        const config = safeSubscription(raw);
        if (!config) {
          setSubscription(null); setStatus('NTFY_NOT_ENABLED');
          const next = { ...emptyNtfy(), enabled:true };
          await saveNtfy(host,next);
          if (alive) setStored(next);
          return;
        }
        setSubscription(config);
        const previous = state.current.topic === config.topic ? state.current : { ...emptyNtfy(),enabled:true,topic:config.topic };
        const batch = await readNotices(config,previous.cursor,previous.seen,abort.signal);
        if (!alive || abort.signal.aborted) return;
        const next = { ...previous, cursor:batch.cursor,
          items:[...previous.items,...batch.items].slice(-32),
          seen:[...previous.seen,...batch.items.map(v=>v.id)].slice(-128) };
        await saveNtfy(host,next);
        if (alive) { setStored(next); setStatus('NTFY_OK'); }
      } catch (e) {
        if (alive) {
          setSubscription(null);
          const code = e instanceof Error ? e.message : '';
          setStatus(/^(HTTP_\d{3}|NTFY_[A-Z_]+)$/.test(code) ? code : 'NTFY_UNAVAILABLE');
        }
      } finally { clearTimeout(timeout); busy = false; }
    };
    void tick();
    const timer = setInterval(() => void tick(),15000);
    const listener = AppState.addEventListener('change',next => {
      if (next === 'active') void tick(); else abort?.abort();
    });
    return () => { alive=false;abort?.abort();clearInterval(timer);listener.remove();setSubscription(null); };
  }, [ready,loadedHost,stored.enabled,transport,host,refresh]);

  const toggle = useCallback(async () => {
    if (!ready || loadedHost !== host || !host) return;
    const current = generation.current;
    const next = { ...state.current, enabled:!state.current.enabled };
    try {
      await saveNtfyEnabled(host,next.enabled);
      if (current === generation.current) { setStored(next);setStatus(''); }
    } catch { if (current === generation.current) setStatus('NTFY_STORAGE'); }
  }, [host,ready,loadedHost]);
  return { enabled:loadedHost === host && stored.enabled, items:loadedHost === host ? stored.items : [], ready:ready && loadedHost === host, subscription:loadedHost === host ? subscription : null,status,toggle, refresh:()=>setRefresh(v=>v+1) };
}
