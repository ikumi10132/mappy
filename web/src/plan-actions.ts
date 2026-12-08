// しおりの予定を「行った」にする (地図のピンを立てて、予定とつなぐ)
import type { Plan } from '../../shared/types';
import type { TripApi } from './api';
import { fromLocalInput, newId, today } from './util';

/**
 * 予定の場所にピンを立て、予定にそのピンを付ける。
 * 行った日時は、今日の予定ならいま、ほかの日なら予定の日時 (時刻がなければ 12:00)。ピンの画面であとから直せる
 */
export async function markVisited(api: TripApi, plan: Plan, me?: string): Promise<void> {
  if (!plan.place) throw new Error('場所が決まっていない予定です');
  const visitedAt = plan.date === today() ? new Date().toISOString() : fromLocalInput(`${plan.date}T${plan.time ?? '12:00'}`)!;
  const pin = await api.putPin({ id: newId(), lat: plan.place.lat, lng: plan.place.lng, name: plan.place.name, visitedAt, memo: plan.memo, by: me });
  await api.putPlan({ ...plan, pinId: pin.id });
}

/** 「行った」を取り消す (立てたピンも消す) */
export async function unmarkVisited(api: TripApi, plan: Plan): Promise<void> {
  const pinId = plan.pinId;
  await api.putPlan({ ...plan, pinId: undefined });
  if (pinId) await api.removePin(pinId);
}
