import { TOKEN_HEADER } from '../../shared/types';
import type { CreateTripResponse, Days, Expense, KakeiboLink, KakeiboStatus, Member, OwnedTrip, Pin, Plan, Reflected, ReflectMode, Transfer, TripData } from '../../shared/types';
import { getConfig } from './config';
import { getAccessToken } from './wsso-client';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(getConfig().apiUrl + path, {
      method,
      headers: { ...headers, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, '通信できませんでした。電波のよいところでやり直してください');
  }
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new ApiError(res.status, json.message ?? `エラーが起きました (${res.status})`);
  return json as T;
}

// ---------- 作成者 (W-SSO でログイン) ----------
async function owner<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new ApiError(401, 'ログインが必要です');
  return request<T>(method, path, { Authorization: `Bearer ${token}` }, body);
}

export const ownerApi = {
  list: () => owner<{ trips: OwnedTrip[] }>('GET', '/trips').then((r) => r.trips),
  create: (name: string, members: string[]) => owner<CreateTripResponse>('POST', '/trips', { name, members }).then((r) => r.trip),
  remove: (id: string) => owner<void>('DELETE', `/trips/${encodeURIComponent(id)}`),
  relink: (id: string) => owner<CreateTripResponse>('POST', `/trips/${encodeURIComponent(id)}/link`).then((r) => r.trip),
};

// ---------- メンバー (招待リンクのトークン) ----------
export function tripApi(token: string) {
  const h = { [TOKEN_HEADER]: token };
  const id = encodeURIComponent;
  return {
    get: () => request<TripData>('GET', '/trip', h),
    addMember: (name: string) => request<Member>('POST', '/members', h, { name }),
    renameMember: (memberId: string, name: string) => request<Member>('PUT', `/members/${id(memberId)}`, h, { name }),
    removeMember: (memberId: string) => request<void>('DELETE', `/members/${id(memberId)}`, h),
    putPin: (p: Pin) => request<Pin>('PUT', `/pins/${id(p.id)}`, h, p),
    removePin: (pinId: string) => request<void>('DELETE', `/pins/${id(pinId)}`, h),
    putExpense: (e: Expense) => request<Expense>('PUT', `/expenses/${id(e.id)}`, h, e),
    removeExpense: (expenseId: string) => request<void>('DELETE', `/expenses/${id(expenseId)}`, h),
    addTransfer: (t: Pick<Transfer, 'from' | 'to' | 'amount' | 'by'>) => request<Transfer>('POST', '/transfers', h, t),
    removeTransfer: (transferId: string) => request<void>('DELETE', `/transfers/${id(transferId)}`, h),
    putPlan: (p: Plan) => request<Plan>('PUT', `/plans/${id(p.id)}`, h, p),
    removePlan: (planId: string) => request<void>('DELETE', `/plans/${id(planId)}`, h),
    putDays: (d: Days | null) => request<{ days: Days | null }>('PUT', '/days', h, d ?? { start: null, end: null }),
  };
}
export type TripApi = ReturnType<typeof tripApi>;

// ---------- 家計簿と連携 (W-SSO + 招待リンクのトークン) ----------
export function kakeiboApi(token: string) {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const access = await getAccessToken();
    if (!access) throw new ApiError(401, 'ログインが必要です');
    return request<T>(method, path, { Authorization: `Bearer ${access}`, [TOKEN_HEADER]: token }, body);
  };
  return {
    status: () => call<KakeiboStatus>('GET', '/kakeibo'),
    link: (memberId: string, categoryId: string | null) => call<{ link: KakeiboLink }>('PUT', '/kakeibo', { memberId, categoryId }),
    /** 家計簿に反映 (旅行の最終日に 1 件) */
    reflect: (mode: ReflectMode, amount?: number) =>
      call<{ reflected: Reflected | null }>('POST', '/kakeibo/sync', { mode, amount }).then((r) => r.reflected),
    unlink: () => call<void>('DELETE', '/kakeibo'),
  };
}
