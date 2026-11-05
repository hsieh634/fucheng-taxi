import { useCallback, useRef, useState } from 'react';

export function useToast() {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<number>();
  const show = useCallback((t: string, ms = 3500) => {
    setText(t);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setText(null), ms);
  }, []);
  const node = text ? <div className="toast" role="status">{text}</div> : null;
  return { show, node };
}
