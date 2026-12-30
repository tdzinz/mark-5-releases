import { useCallback, useEffect, useState } from 'react';
import { desktop, type UpdateState } from './desktop';

const STORAGE_KEY = 'mark5_last_version';

/** Đã từng dùng Mark 5 trên máy này, tính cả các bản chưa ghi số phiên bản. */
const usedBefore = () => ['mark5_prefs', 'mark5_devices'].some((key) => window.localStorage.getItem(key) !== null);

export function useAppUpdate() {
  const [state, setState] = useState<UpdateState | null>(null);
  const [justUpdated, setJustUpdated] = useState(false);
  const [returning] = useState(usedBefore); // đọc trước khi app tự lưu lựa chọn đầu tiên

  useEffect(() => {
    if (!desktop) return;
    const off = desktop.onUpdate(setState);
    void desktop.getUpdate().then((now) => {
      setState((current) => current ?? now);
      if (now.phase === 'off') return;
      const last = window.localStorage.getItem(STORAGE_KEY);
      setJustUpdated(last ? last !== now.current : returning);
      window.localStorage.setItem(STORAGE_KEY, now.current);
    });
    return off;
  }, [returning]);

  const check = useCallback(() => void desktop?.checkUpdate(), []);
  const install = useCallback(() => void desktop?.installUpdate(), []);
  const hideNews = useCallback(() => setJustUpdated(false), []);
  return { state, justUpdated, check, install, hideNews };
}
