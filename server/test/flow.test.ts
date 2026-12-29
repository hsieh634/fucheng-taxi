import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeOldLocationLogs } from '../src/cleanup.js';
import { pool } from '../src/db.js';
import { step, sweep } from '../src/dispatch.js';
import { commissionFor, estimateFare } from '../src/fare.js';
import { defaultSettings } from '../src/settings.js';
import { STATION, SKM, admin, api, events, login, offersFor, onlineDriver, resetDb, setSettings } from './helpers.js';

beforeEach(resetDb);
afterAll(async () => {
  await pool.end();
});

// 往北約 n 公尺
const north = (m: number) => ({ lat: STATION.lat + m / 111_000, lng: STATION.lng });

async function callTaxi(token: string) {
  const r = await api('POST', '/api/orders', token, { pickup: STATION, dropoff: SKM, paymentMethod: 'cash' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.order;
}

describe('車資', () => {
  it('依跳表規則計算', () => {
    const f = { ...defaultSettings.fare, nightSurcharge: 0 };
    expect(estimateFare(1000, f)).toBe(85);
    expect(estimateFare(1500, f)).toBe(85);
    expect(estimateFare(1501, f)).toBe(90);
    expect(estimateFare(3000, f)).toBe(115);
  });
  it('夜間加成', () => {
    const night = new Date('2026-11-05T16:30:00Z'); // 台灣 00:30
    const day = new Date('2026-11-05T04:00:00Z'); // 台灣 12:00
    expect(estimateFare(1000, defaultSettings.fare, night)).toBe(105);
    expect(estimateFare(1000, defaultSettings.fare, day)).toBe(85);
  });
  it('抽成無條件進位', () => {
    expect(commissionFor(245, 10)).toBe(25);
    expect(commissionFor(200, 10)).toBe(20);
  });
});

describe('登入', () => {
  it('驗證碼錯誤會被拒絕，正確才能登入', async () => {
    const phone = '0912345678';
    expect((await api('POST', '/api/auth/otp', undefined, { phone })).status).toBe(200);
    const bad = await api('POST', '/api/auth/verify', undefined, { phone, code: '000000x', as: 'passenger' });
    expect(bad.status).toBe(400);
    const p = await login('passenger', '0912345679');
    const me = await api('GET', '/api/me', p.token);
    expect(me.body.user.role).toBe('passenger');
  });

  it('手機號碼格式錯誤', async () => {
    const r = await api('POST', '/api/auth/otp', undefined, { phone: '12345' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('invalid_phone');
  });

  it('30 秒內不能重發驗證碼', async () => {
    const phone = '0922000111';
    expect((await api('POST', '/api/auth/otp', undefined, { phone })).status).toBe(200);
    expect((await api('POST', '/api/auth/otp', undefined, { phone })).status).toBe(429);
  });

  it('沒登入不能叫車，乘客不能用司機功能', async () => {
    expect((await api('POST', '/api/orders', undefined, { pickup: STATION, dropoff: SKM })).status).toBe(401);
    const p = await login('passenger');
    expect((await api('GET', '/api/driver/state', p.token)).status).toBe(403);
    expect((await api('GET', '/api/admin/overview', p.token)).status).toBe(403);
  });
});

describe('司機審核', () => {
  it('未審核的司機不能上線', async () => {
    const d = await login('driver');
    await api('PUT', '/api/driver/profile', d.token, { name: '王大明', plate: 'tda 0001'.replace(' ', '-'), licenseNo: 'A1', permitNo: 'B1' });
    const r = await api('POST', '/api/driver/online', d.token, { online: true });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('not_approved');

    const a = await admin();
    expect((await api('POST', `/api/admin/drivers/${d.id}/status`, a.token, { status: 'approved' })).status).toBe(200);
    expect((await api('POST', '/api/driver/online', d.token, { online: true })).status).toBe(200);
  });
});

describe('搶單制', () => {
  it('推播給範圍內的空車，多人同時搶只有一人成功', async () => {
    const near = await Promise.all([onlineDriver(north(300).lat, north(300).lng), onlineDriver(north(800).lat, north(800).lng), onlineDriver(north(1500).lat, north(1500).lng)]);
    const far = await onlineDriver(north(9000).lat, north(9000).lng);
    const p = await login('passenger');
    const order = await callTaxi(p.token);
    expect(order.status).toBe('dispatching');
    expect(order.estFare).toBeGreaterThan(85);

    for (const d of near) expect(offersFor(d.id).map((o) => o.orderId)).toContain(order.id);
    expect(offersFor(far.id)).toHaveLength(0);

    const results = await Promise.all(near.map((d) => api('POST', `/api/driver/offers/${order.id}/accept`, d.token)));
    const ok = results.filter((r) => r.status === 200);
    const lost = results.filter((r) => r.status === 409);
    expect(ok).toHaveLength(1);
    expect(lost).toHaveLength(2);
    for (const r of lost) expect(r.body.error.code).toBe('taken');

    const winner = near[results.findIndex((r) => r.status === 200)];
    const cur = await api('GET', '/api/orders/current', p.token);
    expect(cur.body.order.status).toBe('accepted');
    expect(cur.body.order.driver.id).toBe(winner.id);
    expect(cur.body.order.driver.plate).toMatch(/^TDA-/);

    // 沒搶到的司機收到關閉通知
    const losers = near.filter((d) => d.id !== winner.id);
    for (const d of losers) {
      expect(events.some((e) => e.to === d.id && e.event === 'offer:closed' && e.payload.orderId === order.id)).toBe(true);
    }
  });

  it('同一位司機不能同時接兩筆', async () => {
    const d = await onlineDriver(north(200).lat, north(200).lng);
    const p1 = await login('passenger');
    const p2 = await login('passenger');
    const o1 = await callTaxi(p1.token);
    const o2 = await callTaxi(p2.token);
    expect((await api('POST', `/api/driver/offers/${o1.id}/accept`, d.token)).status).toBe(200);
    const second = await api('POST', `/api/driver/offers/${o2.id}/accept`, d.token);
    expect(second.status).toBe(409);
  });

  it('派單截止還沒人接就變成無人接單', async () => {
    const p = await login('passenger');
    const order = await callTaxi(p.token);
    await pool.query(`UPDATE orders SET dispatch_deadline = now() - interval '1 second' WHERE id = $1`, [order.id]);
    await step(order.id);
    const cur = await api('GET', `/api/orders/${order.id}`, p.token);
    expect(cur.body.order.status).toBe('no_driver');
  });

  it('叫車後才上線的司機也會收到單', async () => {
    const p = await login('passenger');
    const order = await callTaxi(p.token);
    const d = await onlineDriver(north(500).lat, north(500).lng);
    await sweep();
    expect(offersFor(d.id).map((o) => o.orderId)).toContain(order.id);
  });
});

describe('自動派最近空車', () => {
  it('先派最近的，婉拒或逾時就換下一位', async () => {
    await setSettings({ dispatchMode: 'nearest' });
    const d1 = await onlineDriver(north(200).lat, north(200).lng);
    const d2 = await onlineDriver(north(700).lat, north(700).lng);
    const d3 = await onlineDriver(north(1200).lat, north(1200).lng);
    const p = await login('passenger');
    const order = await callTaxi(p.token);

    expect(offersFor(d1.id)).toHaveLength(1);
    expect(offersFor(d2.id)).toHaveLength(0);

    await api('POST', `/api/driver/offers/${order.id}/decline`, d1.token);
    expect(offersFor(d2.id)).toHaveLength(1);
    expect(offersFor(d3.id)).toHaveLength(0);

    // d2 沒回應，時間到
    await pool.query(`UPDATE order_offers SET expires_at = now() - interval '1 second' WHERE order_id = $1 AND driver_id = $2`, [order.id, d2.id]);
    await step(order.id);
    expect(offersFor(d3.id)).toHaveLength(1);

    // 逾時的派單不能再接
    const late = await api('POST', `/api/driver/offers/${order.id}/accept`, d2.token);
    expect(late.status).toBe(409);
    expect((await api('POST', `/api/driver/offers/${order.id}/accept`, d3.token)).status).toBe(200);
  });
});

describe('完整行程', () => {
  it('接單、抵達、上車、完成、扣點、評分', async () => {
    const d = await onlineDriver(north(300).lat, north(300).lng, 100);
    const p = await login('passenger');
    const order = await callTaxi(p.token);
    await api('POST', `/api/driver/offers/${order.id}/accept`, d.token);

    // 狀態不能跳步
    expect((await api('POST', `/api/driver/orders/${order.id}/start`, d.token)).status).toBe(409);
    expect((await api('POST', `/api/driver/orders/${order.id}/arrive`, d.token)).body.order.status).toBe('arrived');
    expect((await api('POST', `/api/orders/${order.id}/cancel`, p.token)).status).toBe(200 /* 抵達後乘客仍可取消 */);
  });

  it('跳表金額決定抽成，點數帳本有紀錄', async () => {
    const d = await onlineDriver(north(300).lat, north(300).lng, 100);
    const p = await login('passenger');
    const order = await callTaxi(p.token);
    await api('POST', `/api/driver/offers/${order.id}/accept`, d.token);
    await api('POST', `/api/driver/orders/${order.id}/arrive`, d.token);
    expect((await api('POST', `/api/driver/orders/${order.id}/start`, d.token)).body.order.status).toBe('on_trip');
    expect((await api('POST', `/api/orders/${order.id}/cancel`, p.token)).status).toBe(409);

    const done = await api('POST', `/api/driver/orders/${order.id}/complete`, d.token, { finalFare: 245 });
    expect(done.body.order.status).toBe('completed');
    expect(done.body.order.commissionPoints).toBe(25);

    const state = await api('GET', '/api/driver/state', d.token);
    expect(state.body.me.points).toBe(75);
    expect(state.body.me.currentOrderId).toBeNull();
    expect(state.body.today).toEqual({ count: 1, fare: 245 });

    const ledger = await api('GET', '/api/driver/ledger', d.token);
    expect(ledger.body.entries[0]).toMatchObject({ delta: -25, balanceAfter: 75, reason: 'commission', orderId: order.id });

    expect((await api('POST', `/api/orders/${order.id}/rate`, p.token, { rating: 5, comment: '很準時' })).status).toBe(200);
    expect((await api('POST', `/api/orders/${order.id}/rate`, p.token, { rating: 1 })).status).toBe(409);
    const st2 = await api('GET', '/api/driver/state', d.token);
    expect(st2.body.me.rating).toBe(5);
  });

  it('點數不足的司機不會收到派單', async () => {
    await setSettings({ minPoints: 50 });
    const poor = await onlineDriver(north(200).lat, north(200).lng, 10);
    const rich = await onlineDriver(north(900).lat, north(900).lng, 100);
    const p = await login('passenger');
    await callTaxi(p.token);
    expect(offersFor(poor.id)).toHaveLength(0);
    expect(offersFor(rich.id)).toHaveLength(1);
  });

  it('司機取消後重新派給其他司機', async () => {
    const d1 = await onlineDriver(north(200).lat, north(200).lng);
    const p = await login('passenger');
    const order = await callTaxi(p.token);
    await api('POST', `/api/driver/offers/${order.id}/accept`, d1.token);
    const d2 = await onlineDriver(north(600).lat, north(600).lng);

    const r = await api('POST', `/api/driver/orders/${order.id}/cancel`, d1.token, { reason: '車子故障' });
    expect(r.body.order.status).toBe('dispatching');
    expect(offersFor(d2.id).map((o) => o.orderId)).toContain(order.id);
    expect(offersFor(d1.id)).toHaveLength(1); // 取消的司機不會再收到同一筆
    expect((await api('GET', '/api/driver/state', d1.token)).body.me.currentOrderId).toBeNull();
  });

  it('有進行中訂單不能下線，也不能重複叫車', async () => {
    const d = await onlineDriver(north(200).lat, north(200).lng);
    const p = await login('passenger');
    const order = await callTaxi(p.token);
    const again = await api('POST', '/api/orders', p.token, { pickup: STATION, dropoff: SKM });
    expect(again.status).toBe(409);
    await api('POST', `/api/driver/offers/${order.id}/accept`, d.token);
    expect((await api('POST', '/api/driver/online', d.token, { online: false })).status).toBe(409);
  });

  it('定位會轉給乘客並寫入定位紀錄', async () => {
    const d = await onlineDriver(north(200).lat, north(200).lng);
    const p = await login('passenger');
    const order = await callTaxi(p.token);
    await api('POST', `/api/driver/offers/${order.id}/accept`, d.token);
    await api('POST', '/api/driver/location', d.token, { lat: north(100).lat, lng: north(100).lng });
    expect(events.some((e) => e.to === p.id && e.event === 'driver:location')).toBe(true);
    const logs = await pool.query('SELECT count(*)::int AS n FROM location_logs WHERE driver_id = $1', [d.id]);
    expect(logs.rows[0].n).toBeGreaterThan(0);
  });
});

describe('清除舊定位紀錄', () => {
  it('超過保存天數的才刪，分批刪到完；0 天表示永久保存', async () => {
    const d = await login('driver');
    const insert = (daysAgo: number, n: number) =>
      pool.query(
        `INSERT INTO location_logs (driver_id, occupied, lat, lng, recorded_at)
         SELECT $1, false, $2, $3, now() - make_interval(days => $4::int) FROM generate_series(1, $5)`,
        [d.id, STATION.lat, STATION.lng, daysAgo, n],
      );
    await insert(400, 7);
    await insert(200, 3);
    await insert(0, 2);
    const count = async () => (await pool.query('SELECT count(*)::int AS n FROM location_logs WHERE driver_id = $1', [d.id])).rows[0].n;

    expect(await purgeOldLocationLogs(0)).toBe(0);
    expect(await count()).toBe(12);

    // 每批 3 筆，7 筆要分三批
    expect(await purgeOldLocationLogs(365, 3)).toBe(7);
    expect(await count()).toBe(5);

    expect(await purgeOldLocationLogs(30)).toBe(3);
    expect(await count()).toBe(2);
  });
});

describe('後台', () => {
  it('電話叫車、人工指派、儲值、匯出', async () => {
    const a = await admin();
    const d = await onlineDriver(north(5000).lat, north(5000).lng, 0); // 在範圍外，只能人工派
    const created = await api('POST', '/api/admin/orders', a.token, {
      passengerName: '林阿嬤',
      passengerPhone: '0933-123-456',
      pickup: STATION,
      dropoff: null,
      note: '行動不便，請到門口',
    });
    expect(created.status).toBe(200);
    const id = created.body.order.id;
    expect(created.body.order.passengerPhone).toBe('0933123456');

    const assigned = await api('POST', `/api/admin/orders/${id}/assign`, a.token, { driverId: d.id });
    expect(assigned.body.order.status).toBe('accepted');

    const top = await api('POST', `/api/admin/drivers/${d.id}/points`, a.token, { delta: 1000, reason: 'topup', note: '現金儲值' });
    expect(top.body.points).toBe(1000);

    const overview = await api('GET', '/api/admin/overview', a.token);
    expect(overview.body.stats.active).toBe(1);
    expect(overview.body.activeOrders[0].id).toBe(id);

    const detail = await api('GET', `/api/admin/orders/${id}`, a.token);
    expect(detail.body.events.map((e: any) => e.type)).toEqual(['created', 'assigned']);

    const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const csv = await api('GET', `/api/admin/export/orders.csv?from=${today}&to=${today}`, a.token);
    expect(csv.status).toBe(200);
    expect(String(csv.body)).toContain('林阿嬤');
  });

  it('申訴案件', async () => {
    const a = await admin();
    const p = await login('passenger');
    const r = await api('POST', '/api/complaints', p.token, { content: '司機態度不好，希望改善' });
    expect(r.status).toBe(200);
    const list = await api('GET', '/api/admin/complaints?status=open', a.token);
    expect(list.body.complaints).toHaveLength(1);
    await api('POST', `/api/admin/complaints/${r.body.id}/close`, a.token, { resolution: '已致電乘客說明並提醒司機' });
    expect((await api('GET', '/api/admin/complaints?status=open', a.token)).body.complaints).toHaveLength(0);
  });

  it('錯誤密碼不能登入後台', async () => {
    await admin();
    const r = await api('POST', '/api/auth/admin', undefined, { username: 'boss', password: 'wrong' });
    expect(r.status).toBe(401);
  });
});
