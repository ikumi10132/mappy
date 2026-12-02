import { useEffect, useState } from 'react';
import { APP_ID } from '../../shared/types';
import { Home } from './components/Home';
import { TripView } from './components/TripView';
import { loadConfig } from './config';
import { initLog } from './wakalabo-log';
import { getAccessToken, handleRedirect } from './wsso-client';

/** URL の #t=<トークン> (# 以降はサーバーに送られないので、アクセスログにも残らない) */
const tokenFromHash = () => location.hash.match(/[#&]t=([A-Za-z0-9_-]{32})/)?.[1] ?? null;

export function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [token, setToken] = useState(tokenFromHash);

  useEffect(() => {
    loadConfig()
      .then((c) => {
        handleRedirect();
        initLog({ url: c.logUrl, app: APP_ID, getToken: getAccessToken });
        setReady(true);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    const onHash = () => setToken(tokenFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (error) return <div className="center error">{error}</div>;
  if (!ready) return <div className="center muted">読み込み中…</div>;
  return token ? <TripView key={token} token={token} onClose={() => (location.hash = '')} /> : <Home />;
}
