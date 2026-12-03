import { useCallback, useRef, useState } from 'react';

export type ToastKind = 'info' | 'success' | 'warn' | 'error';

export interface Toast {
  id: number;
  kind: ToastKind;
  msg: string;
}

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback(
    (msg: string, kind: ToastKind = 'info') => {
      seq.current += 1;
      const id = seq.current;
      setToasts((prev) => [...prev, { id, kind, msg }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4600);
    },
    [],
  );

  return { toasts, notify, dismiss };
}
