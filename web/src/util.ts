// 画面で使う小物

/** ピンや支出の id (古い Safari には crypto.randomUUID がないので getRandomValues で作る) */
export function newId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;

const pad = (n: number) => String(n).padStart(2, '0');

/** Date → <input type="datetime-local"> の値 (端末の時刻) */
export const toLocalInput = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** <input type="datetime-local"> の値 → ISO。古い Safari は時差なしの日時を UTC として読むので、自分で分解する */
export function fromLocalInput(v: string): string | null {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  return new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!).toISOString();
}

export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function formatVisited(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const formatDate = (ymd: string) => {
  const [, m, d] = ymd.split('-');
  return `${Number(m)}/${Number(d)}`;
};

/** localStorage (使えない環境では何もしない) */
export const storage = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown) {
    try {
      if (value === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* 保存できなくても動く */
    }
  },
};

/** この端末で開いた旅行 (招待リンクで入った人が、次からホームから開けるように) */
export interface RecentTrip {
  token: string;
  name: string;
  openedAt: number;
}
const RECENT_KEY = 'mappy.recent';
export const recentTrips = () => storage.get<RecentTrip[]>(RECENT_KEY, []);
export function rememberTrip(t: Omit<RecentTrip, 'openedAt'>) {
  const list = recentTrips().filter((r) => r.token !== t.token);
  storage.set(RECENT_KEY, [{ ...t, openedAt: Date.now() }, ...list].slice(0, 20));
}
export function forgetTrip(token: string) {
  storage.set(RECENT_KEY, recentTrips().filter((r) => r.token !== token));
}

export const tripUrl = (token: string) => `${location.origin}/#t=${token}`;

/** 招待リンクを送る (共有シートがなければコピー) */
export async function shareLink(name: string, token: string): Promise<'shared' | 'copied' | 'failed'> {
  const url = tripUrl(token);
  const nav = navigator as Navigator & { share?: (d: { title?: string; text?: string; url?: string }) => Promise<void> };
  if (nav.share) {
    try {
      await nav.share({ title: `mappy: ${name}`, text: `「${name}」の割り勘と地図`, url });
      return 'shared';
    } catch {
      /* キャンセルされたらコピーにする */
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return 'copied';
  } catch {
    window.prompt('このリンクをコピーして送ってください', url);
    return 'failed';
  }
}

/** いまの時刻 HH:MM (端末の時刻) */
export const nowTime = () => {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
/** 12/20(土) */
export const formatDay = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  return `${m}/${d}(${WEEK[new Date(y, m - 1, d).getDay()]})`;
};
