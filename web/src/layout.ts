import { useEffect, useMemo, useRef, useState } from 'react';

/** この幅から PC の画面 (タブを上に・しおりと地図を左右に並べる・チェックボックスで選ぶ) にする。styles.css の @media と同じ値 */
export const WIDE_QUERY = '(min-width: 900px)';

const matches = () => typeof window.matchMedia === 'function' && window.matchMedia(WIDE_QUERY).matches;

/** 画面が広い (PC・横向きの iPad) か。幅が変わったら追いかける */
export function useWide(): boolean {
  const [wide, setWide] = useState(matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(WIDE_QUERY);
    const on = () => setWide(mq.matches);
    on();
    // iOS 12 の Safari は MediaQueryList.addEventListener がない
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', on);
      return () => mq.removeEventListener('change', on);
    }
    mq.addListener(on);
    return () => mq.removeListener(on);
  }, []);
  return wide;
}

/**
 * PC のチェックボックスで選ぶ。order は画面に並んでいる順の id (Shift を押しながらで、前に押したところからまとめて選ぶ)。
 * 消えた id は自動で外れる。Esc で解除 (シートが開いているときはシートを閉じるだけ)
 */
export function useChecks(order: string[]) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const lastRef = useRef<string | null>(null);
  const checked = useMemo(() => new Set(order.filter((id) => picked.has(id))), [order, picked]);

  const clear = () => {
    setPicked(new Set());
    lastRef.current = null;
  };

  useEffect(() => {
    if (!checked.size) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.sheet-backdrop')) clear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [checked.size]);

  const toggle = (id: string, shift: boolean) => {
    const on = !checked.has(id);
    const from = lastRef.current ? order.indexOf(lastRef.current) : -1;
    const to = order.indexOf(id);
    const ids = shift && from >= 0 && to >= 0 ? order.slice(Math.min(from, to), Math.max(from, to) + 1) : [id];
    setPicked((cur) => {
      const next = new Set(cur);
      for (const x of ids) {
        if (on) next.add(x);
        else next.delete(x);
      }
      return next;
    });
    lastRef.current = id;
  };

  /** 全部選ぶ (全部選んでいたら解除) */
  const toggleAll = () => {
    if (order.length && checked.size === order.length) clear();
    else setPicked(new Set(order));
  };

  return { checked, toggle, toggleAll, clear };
}
