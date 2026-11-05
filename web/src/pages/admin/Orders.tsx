import { useCallback, useEffect, useState } from 'react';
import { api, download } from '../../lib/api';
import { PAYMENT, STATUS, dateTime, hm, km, type Order, type OrderStatus } from '../../lib/format';
import { todayTaipei } from '../../lib/format';

const EVENT_TEXT: Record<string, string> = {
  created: '建立訂單',
  offered: '推播派單',
  declined: '司機略過',
  accepted: '司機接單',
  assigned: '客服指派',
  arrived: '司機抵達',
  started: '乘客上車',
  completed: '完成行程',
  cancelled: '取消',
  driver_cancelled: '司機取消，重新派單',
  no_driver: '無人接單',
  redispatch: '重新派單',
  rated: '乘客評分',
};

export function Orders({ toast }: { toast: (t: string) => void }) {
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState(todayTaipei());
  const [to, setTo] = useState(todayTaipei());
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ total: number; orders: Order[] } | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const LIMIT = 50;

  const load = useCallback(async () => {
    const p = new URLSearchParams({ limit: String(LIMIT), offset: String(page * LIMIT) });
    if (status) p.set('status', status);
    if (q.trim()) p.set('q', q.trim());
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    try {
      setData(await api('admin', 'GET', `/api/admin/orders?${p}`));
    } catch (x: any) {
      toast(x.message);
    }
  }, [status, q, from, to, page, toast]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      <div className="row between wrap"><h1 style={{ fontSize: 20 }}>訂單</h1>
        <button className="btn sm" onClick={() => download('admin', `/api/admin/export/orders.csv?from=${from}&to=${to}`, `orders-${from}-${to}.csv`).catch((x) => toast(x.message))}>匯出 CSV（{from} 至 {to}）</button>
      </div>
      <div className="card">
        <div className="form-grid">
          <label className="field" htmlFor="of-status"><span>狀態</span>
            <select id="of-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }}>
              <option value="">全部</option>
              {(Object.keys(STATUS) as OrderStatus[]).map((s) => <option key={s} value={s}>{STATUS[s].text}</option>)}
            </select>
          </label>
          <label className="field" htmlFor="of-from"><span>從</span><input id="of-from" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(0); }} /></label>
          <label className="field" htmlFor="of-to"><span>到</span><input id="of-to" type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(0); }} /></label>
          <label className="field" htmlFor="of-q"><span>搜尋（單號、電話、車牌、地址）</span><input id="of-q" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} /></label>
        </div>
        {!data ? <div className="spinner" /> : (
          <>
            <p className="fine">共 {data.total} 筆</p>
            <div className="table-wrap">
              <table>
                <thead><tr><th>單號</th><th>時間</th><th>乘客</th><th>路線</th><th>司機</th><th>車資</th><th>狀態</th></tr></thead>
                <tbody>
                  {data.orders.map((o) => (
                    <tr key={o.id} className="clickable" onClick={() => setOpenId(o.id)}>
                      <td className="mono">#{o.id}</td>
                      <td className="mono nowrap">{dateTime(o.createdAt)}</td>
                      <td>{o.passengerName}<div className="fine mono">{o.passengerPhone}</div></td>
                      <td>{o.pickup.address}{o.dropoff && <div className="fine">→ {o.dropoff.address}</div>}</td>
                      <td>{o.driverName ?? '—'}{o.plate && <div><span className="plate">{o.plate}</span></div>}</td>
                      <td className="mono">{o.finalFare ?? (o.estFare != null ? `約${o.estFare}` : '—')}</td>
                      <td><span className={`pill ${STATUS[o.status].tone}`}>{STATUS[o.status].text}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row">
              <button className="btn sm" disabled={page === 0} onClick={() => setPage(page - 1)}>上一頁</button>
              <span className="fine">第 {page + 1} 頁</span>
              <button className="btn sm" disabled={(page + 1) * LIMIT >= data.total} onClick={() => setPage(page + 1)}>下一頁</button>
            </div>
          </>
        )}
      </div>
      {openId && <OrderDrawer id={openId} onClose={() => setOpenId(null)} onChanged={load} toast={toast} />}
    </>
  );
}

function OrderDrawer({ id, onClose, onChanged, toast }: { id: number; onClose: () => void; onChanged: () => void; toast: (t: string) => void }) {
  const [d, setD] = useState<{ order: Order; events: any[]; offers: any[] } | null>(null);
  const load = useCallback(() => api('admin', 'GET', `/api/admin/orders/${id}`).then(setD).catch((x) => toast(x.message)), [id, toast]);
  useEffect(() => {
    load();
  }, [load]);

  async function act(path: string, body?: unknown) {
    try {
      await api('admin', 'POST', path, body);
      await load();
      onChanged();
    } catch (x: any) {
      toast(x.message);
    }
  }

  if (!d) return <aside className="drawer"><div className="spinner" /></aside>;
  const o = d.order;
  const RESP: Record<string, string> = { accepted: '接單', declined: '略過', expired: '逾時', closed: '關閉' };
  return (
    <aside className="drawer" aria-label={`訂單 #${o.id}`}>
      <div className="row between"><h2 style={{ fontSize: 18 }}>訂單 #{o.id}</h2><button className="btn sm" onClick={onClose}>關閉</button></div>
      <span className={`pill ${STATUS[o.status].tone}`} style={{ alignSelf: 'flex-start' }}>{STATUS[o.status].text}</span>
      <div className="panel sunk stack sm">
        <div>乘客：{o.passengerName} <span className="mono">{o.passengerPhone}</span></div>
        <div>上車：{o.pickup.address}</div>
        {o.dropoff && <div>下車：{o.dropoff.address}</div>}
        {o.note && <div>備註：{o.note}</div>}
        <div>預估：{km(o.estDistanceM)} · {o.estFare ?? '—'} 元 · {PAYMENT[o.paymentMethod]}</div>
        {o.finalFare != null && <div>實收：{o.finalFare} 元 · 抽成 {o.commissionPoints} 點</div>}
        {o.driver && <div>司機：{o.driver.name} <span className="plate">{o.driver.plate}</span> <span className="mono">{o.driver.phone}</span></div>}
        {o.rating && <div>評分：{'★'.repeat(o.rating)}</div>}
        {o.cancelReason && <div>取消原因：{o.cancelReason}</div>}
      </div>
      <div className="row wrap">
        {o.status === 'no_driver' && <button className="btn sm" onClick={() => act(`/api/admin/orders/${o.id}/redispatch`)}>重新派單</button>}
        {['dispatching', 'accepted', 'arrived', 'on_trip'].includes(o.status) && <button className="btn sm danger" onClick={() => act(`/api/admin/orders/${o.id}/cancel`, { reason: '客服取消' })}>取消訂單</button>}
      </div>
      <h3 style={{ fontSize: 15 }}>處理紀錄</h3>
      <ol className="timeline">
        {d.events.map((e) => (
          <li key={e.id}><time>{hm(e.createdAt)}</time><span>{EVENT_TEXT[e.type] ?? e.type}{e.actorName && `（${e.actorName}）`}{e.data?.reason && `：${e.data.reason}`}{e.data?.finalFare != null && `，跳表 ${e.data.finalFare} 元`}</span></li>
        ))}
      </ol>
      <h3 style={{ fontSize: 15 }}>派單對象</h3>
      {d.offers.length === 0 ? <p className="fine">沒有派給任何司機。</p> : (
        <table>
          <thead><tr><th>司機</th><th>距離</th><th>結果</th></tr></thead>
          <tbody>{d.offers.map((f) => <tr key={f.driverId}><td>{f.name} <span className="plate">{f.plate}</span></td><td className="mono">{km(f.distanceM)}</td><td>{f.response ? RESP[f.response] : '等待回覆'}</td></tr>)}</tbody>
        </table>
      )}
    </aside>
  );
}
