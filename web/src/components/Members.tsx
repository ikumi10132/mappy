import { useState } from 'react';
import type { TripData } from '../../../shared/types';
import type { TripApi } from '../api';

/** メンバーの一覧。タップで「自分」を選ぶ。追加・名前の変更・削除 */
export function Members({
  data,
  api,
  me,
  onPick,
  onChanged,
}: {
  data: TripData;
  api: TripApi;
  me?: string;
  onPick: (id: string) => void;
  onChanged: () => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const run = async (f: () => Promise<unknown>) => {
    setError('');
    try {
      await f();
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div>
      <p className="muted small">自分の名前をタップしてください。支出を入れるときの「払った人」になります (この端末だけの設定)。</p>
      <ul className="list">
        {data.members.map((m) => (
          <li key={m.id} className="row">
            <button className={`row-main ${m.id === me ? 'me' : ''}`} onClick={() => onPick(m.id)}>
              {m.id === me ? '✓ ' : ''}
              {m.name}
            </button>
            <button
              className="link muted"
              onClick={() => {
                const next = window.prompt('名前を変える', m.name)?.trim();
                if (next && next !== m.name) void run(() => api.renameMember(m.id, next));
              }}
            >
              名前
            </button>
            <button
              className="link danger"
              onClick={() => window.confirm(`${m.name} をメンバーから外しますか？`) && void run(() => api.removeMember(m.id))}
            >
              外す
            </button>
          </li>
        ))}
      </ul>
      <div className="inline-form">
        <input value={name} maxLength={40} placeholder="メンバーを追加" onChange={(e) => setName(e.target.value)} />
        <button
          disabled={!name.trim()}
          onClick={() =>
            void run(async () => {
              await api.addMember(name.trim());
              setName('');
            })
          }
        >
          追加
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
