import { useEffect, useRef, type ReactNode } from 'react';

/** PC: 一覧の上の「すべて選ぶ」 */
export function CheckAll({ count, total, onToggle }: { count: number; total: number; onToggle: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = count > 0 && count < total;
  }, [count, total]);
  if (!total) return null;
  return (
    <label className="check-all">
      <input ref={ref} type="checkbox" className="sel" checked={count > 0 && count === total} onChange={onToggle} />
      すべて選ぶ
      <span className="muted small">Shift を押しながらクリックで範囲選択・Esc で解除</span>
    </label>
  );
}

/** チェックボックスの shift (範囲選択) を読む */
export const shiftOf = (e: { nativeEvent: Event }) => (e.nativeEvent as MouseEvent).shiftKey === true;

/** PC: 選んだものをまとめて操作するバー (1 つ以上選んだときだけ出す) */
export function BulkBar({
  count,
  summary,
  error,
  onClear,
  children,
}: {
  count: number;
  summary?: string;
  error?: string;
  onClear: () => void;
  children: ReactNode;
}) {
  if (!count) return null;
  return (
    <div className="card bulk-bar" role="region" aria-label="選んだものの一括操作">
      <div className="bulk-head">
        <b>{count} 件を選択中</b>
        {summary && <span className="muted small">{summary}</span>}
        <span className="grow" />
        <button className="link muted" onClick={onClear}>
          選択を解除
        </button>
      </div>
      <div className="bulk-actions">{children}</div>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}
