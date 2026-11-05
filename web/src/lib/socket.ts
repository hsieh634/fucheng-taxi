import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { getToken, type Role } from './api';

/** 依角色建立即時連線；handlers 用 ref 保存，避免每次重繪都重新連線 */
export function useSocket(role: Role, enabled: boolean, handlers: Record<string, (payload: any) => void>) {
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (!enabled) return;
    const s = io({ path: '/socket.io', auth: { token: getToken(role) }, transports: ['websocket', 'polling'] });
    socketRef.current = s;
    s.on('connect', () => {
      setConnected(true);
      handlersRef.current.connect?.(null);
    });
    s.on('disconnect', () => setConnected(false));
    s.onAny((event, payload) => handlersRef.current[event]?.(payload));
    return () => {
      s.close();
      socketRef.current = null;
      setConnected(false);
    };
  }, [role, enabled]);

  return { connected, socket: socketRef };
}
