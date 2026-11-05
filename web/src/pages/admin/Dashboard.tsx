import { useEffect, useMemo, useState } from 'react';
import { MapView, type MapMarker } from '../../components/MapView';
import { PlacePicker } from '../../components/PlacePicker';
import { api } from '../../lib/api';
import { STATUS, haversineM, hm, km, money, type Order, type Place } from '../../lib/format';
import type { Overview } from './Admin';

export interface DriverRow {
  id: number;
  name: string;
  phone: string;
  plate: string;
  status: string;
  online: boolean;
  currentOrderId: number | null;
  orderStatus: string | null;
  points: number;
  lat: number | null;
  lng: number | null;
  locationAt: string | null;
  fresh?: boolean;
}

const AREA = { lat: 22.9971, lng: 120.2126 };

export function Dashboard({ overview, reload, toast }: { overview: Overview; reload: () => void; toast: (t: string) => void }) {
  const { stats, drivers, activeOrders } = overview;
  const [places, setPlaces] = useState<Array<Place & { name: string }>>([]);
  const [assignFor, setAssignFor] = useState<number | null>(null);
  useEffect(() => {
    api<{ places: Array<Place & { name: string }> }>(null, 'GET', '/api/places').then((r) => setPlaces(r.places)).catch(() => {});
  }, []);

  const markers: MapMarker[] = useMemo(() => {
    const list: MapMarker[] = [];
    for (const d of drivers) {
      if (d.lat == null || d.lng == null) continue;
      const kind = d.orderStatus === 'on_trip' ? 'carTrip' : d.currentOrderId ? 'carBusy' : d.online && d.fresh !== false ? 'car' : 'carOff';
      list.push({ id: `d${d.id}`, kind, lat: d.lat, lng: d.lng, label: d.name.slice(0, 1) + ' ' + d.plate.slice(-4), title: `${d.name} ${d.plate}` });
    }
    for (const o of activeOrders) if (o.status === 'dispatching') list.push({ id: `o${o.id}`, kind: 'pickup', ...o.pickup, label: `#${o.id}` });
    return list;
  }, [drivers, activeOrders]);

  const idle = drivers.filter((d) => d.online && !d.currentOrderId);

  async function act(path: string, body?: unknown) {
    try {
      await api('admin', 'POST', path, body);
      reload();
    } catch (x: any) {
      toast(x.message);
    }
  }

  return (
    <>
      <div className="kpis">
        <div className="kpi"><span className="lbl">進行中訂單</span><b>{activeOrders.length}</b></div>
        <div className="kpi"><span className="lbl">今日完成</span><b>{stats.completedToday}</b></div>
        <div className="kpi"><span className="lbl">今日無人接單 / 取消</span><b>{stats.noDriverToday} / {stats.cancelledToday}</b></div>
        <div className="kpi"><span className="lbl">線上司機 / 空車</span><b>{drivers.filter((d) => d.online).length} / {idle.length}</b></div>
        <div className="kpi"><span className="lbl">今日車資</span><b>{money(stats.fareToday)}</b></div>
        <div className="kpi"><span className="lbl">今日抽成點數</span><b>{money(stats.commissionToday)}</b></div>
      </div>
      <div className="grid2">
        <div className="card">
          <div className="row between wrap"><h2>即時車輛地圖</h2><span className="fine">綠＝空車　藍＝接客中　黃＝載客中　灰＝定位過舊</span></div>
          <div className="admin-map"><MapView center={AREA} zoom={13} markers={markers} /></div>
        </div>
        <PhoneOrder places={places} onCreated={() => { toast('已建立訂單，開始派單'); reload(); }} toast={toast} />
      </div>
      <div className="card">
        <h2>進行中訂單</h2>
        {activeOrders.length === 0 ? <p className="fine">目前沒有進行中的訂單。</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>單號</th><th>時間</th><th>乘客</th><th>路線</th><th>司機</th><th>狀態</th><th /></tr></thead>
              <tbody>
                {activeOrders.map((o) => (
                  <tr key={o.id}>
                    <td className="mono">#{o.id}</td>
                    <td className="mono">{hm(o.createdAt)}</td>
                    <td>{o.passengerName}<div className="fine mono">{o.passengerPhone}</div></td>
                    <td>{o.pickup.address}{o.dropoff && <div className="fine">→ {o.dropoff.address}</div>}{o.note && <div className="fine">備註：{o.note}</div>}</td>
                    <td>{o.driver ? <>{o.driver.name}<div><span className="plate">{o.driver.plate}</span></div></> : <span className="fine">—</span>}</td>
                    <td><span className={`pill ${STATUS[o.status].tone}`}>{STATUS[o.status].text}</span></td>
                    <td className="nowrap">
                      <div className="row wrap">
                        {o.status === 'dispatching' && <button className="btn sm" onClick={() => setAssignFor(assignFor === o.id ? null : o.id)}>人工指派</button>}
                        <button className="btn sm danger" onClick={() => act(`/api/admin/orders/${o.id}/cancel`, { reason: '客服取消' })}>取消</button>
                      </div>
                      {assignFor === o.id && (
                        <div className="results" style={{ marginTop: 6 }}>
                          {idle.length === 0 && <div className="fine" style={{ padding: 8 }}>沒有空車</div>}
                          {idle
                            .map((d) => ({ d, m: d.lat != null && d.lng != null ? haversineM(o.pickup, { lat: d.lat, lng: d.lng }) : Infinity }))
                            .sort((a, b) => a.m - b.m)
                            .map(({ d, m }) => (
                              <button key={d.id} onClick={() => { setAssignFor(null); act(`/api/admin/orders/${o.id}/assign`, { driverId: d.id }); }}>
                                {d.name} {d.plate} <span className="fine">{Number.isFinite(m) ? km(m) : '無定位'}</span>
                              </button>
                            ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function PhoneOrder({ places, onCreated, toast }: { places: Array<Place & { name: string }>; onCreated: () => void; toast: (t: string) => void }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pickup, setPickup] = useState<Place | null>(null);
  const [dropoff, setDropoff] = useState<Place | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!pickup) return toast('請選上車地點');
        setBusy(true);
        try {
          await api('admin', 'POST', '/api/admin/orders', { passengerName: name, passengerPhone: phone, pickup, dropoff, note });
          setName(''); setPhone(''); setPickup(null); setDropoff(null); setNote('');
          onCreated();
        } catch (x: any) {
          toast(x.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>電話 / LINE 代客叫車</h2>
      <div className="row">
        <label className="field grow" htmlFor="po-name"><span>乘客稱呼</span><input id="po-name" value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <label className="field grow" htmlFor="po-phone"><span>手機</span><input id="po-phone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required /></label>
      </div>
      <PlacePicker id="po-pickup" label="上車地點" value={pickup} onChange={setPickup} places={places} />
      <PlacePicker id="po-dropoff" label="目的地（選填）" value={dropoff} onChange={setDropoff} places={places} optional />
      <label className="field" htmlFor="po-note"><span>備註</span><input id="po-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：行動不便、需要後車廂" /></label>
      <button className="btn primary" disabled={busy}>{busy ? '建立中…' : '建立訂單並派單'}</button>
    </form>
  );
}
