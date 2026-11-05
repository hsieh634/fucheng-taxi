import { useCallback, useEffect, useMemo, useState } from 'react';
import { MapView, type MapMarker } from '../components/MapView';
import { PhoneLogin } from '../components/PhoneLogin';
import { PlacePicker } from '../components/PlacePicker';
import { useToast } from '../components/Toast';
import { api, getToken, setToken } from '../lib/api';
import { PAYMENT, STATUS, dateTime, etaSeconds, km, minutes, money, type LatLng, type Order, type Place } from '../lib/format';
import { useSocket } from '../lib/socket';

interface AppConfig { serviceArea: { lat: number; lng: number; zoom: number; name: string }; supportPhone: string; mapsSearch: boolean }
interface Quote { distanceM: number | null; durationS: number | null; fare: number | null }

export default function Ride() {
  const [authed, setAuthed] = useState(Boolean(getToken('passenger')));
  const [me, setMe] = useState<{ id: number; name: string; phone: string } | null>(null);
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [places, setPlaces] = useState<Array<Place & { name: string }>>([]);
  const [order, setOrder] = useState<Order | null>(null);
  const [tab, setTab] = useState<'ride' | 'history'>('ride');
  const toast = useToast();

  const loadCurrent = useCallback(async () => {
    try {
      const r = await api<{ order: Order | null }>('passenger', 'GET', '/api/orders/current');
      setOrder(r.order);
    } catch (e: any) {
      if (e.status === 401) setAuthed(false);
    }
  }, []);

  useEffect(() => {
    api<AppConfig>(null, 'GET', '/api/config').then(setCfg).catch(() => {});
    api<{ places: Array<Place & { name: string }> }>(null, 'GET', '/api/places').then((r) => setPlaces(r.places)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!authed) return;
    api<{ user: any }>('passenger', 'GET', '/api/me')
      .then((r) => {
        if (r.user.role !== 'passenger') {
          setToken('passenger', null);
          setAuthed(false);
          return;
        }
        setMe(r.user);
      })
      .catch(() => setAuthed(false));
    loadCurrent();
  }, [authed, loadCurrent]);

  const { connected } = useSocket('passenger', authed, {
    connect: () => loadCurrent(),
    'order:update': (o: Order) => {
      setOrder((cur) => {
        if (cur && cur.id !== o.id) return cur;
        if (cur && cur.status !== o.status) {
          if (o.status === 'accepted' && cur.status === 'dispatching') toast.show(`${o.driver?.name ?? '司機'}已接單，正在前往`);
          if (o.status === 'dispatching' && cur.status !== 'dispatching') toast.show('原司機取消了，正在幫你重新找車');
          if (o.status === 'arrived') toast.show('司機已抵達上車地點');
        }
        return o;
      });
    },
    'driver:location': (p: { orderId: number; lat: number; lng: number }) => {
      setOrder((cur) => (cur && cur.id === p.orderId && cur.driver ? { ...cur, driver: { ...cur.driver, lat: p.lat, lng: p.lng } } : cur));
    },
  });

  if (!authed) {
    return <PhoneLogin as="passenger" title="登入叫車" subtitle="用手機號碼登入，第一次使用會自動建立帳號。" onDone={() => setAuthed(true)} />;
  }
  if (me && !me.name) return <NameForm onDone={(name) => setMe({ ...me, name })} />;
  if (!cfg || !me) return <div className="center-page"><div className="spinner" aria-label="載入中" /></div>;

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">府城派車</span>
        <span className="fine">{me.name}{!connected && ' · 連線中…'}</span>
      </header>
      {tab === 'ride' ? (
        <RideScreen cfg={cfg} places={places} order={order} setOrder={setOrder} toast={toast.show} />
      ) : (
        <History onLogout={() => { setToken('passenger', null); setAuthed(false); setMe(null); }} supportPhone={cfg.supportPhone} />
      )}
      <nav className="tabs">
        <button aria-current={tab === 'ride' ? 'page' : undefined} onClick={() => setTab('ride')}>叫車</button>
        <button aria-current={tab === 'history' ? 'page' : undefined} onClick={() => setTab('history')}>紀錄與帳號</button>
      </nav>
      {toast.node}
    </div>
  );
}

function NameForm({ onDone }: { onDone: (name: string) => void }) {
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  return (
    <div className="center-page">
      <form
        className="login-card"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('passenger', 'PATCH', '/api/me', { name });
            onDone(name.trim());
          } catch (x: any) {
            setErr(x.message);
          }
        }}
      >
        <h1 style={{ fontSize: 20 }}>司機要怎麼稱呼你？</h1>
        <label className="field" htmlFor="name-input"><span>稱呼</span><input id="name-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：林小姐" required maxLength={30} /></label>
        {err && <p className="err">{err}</p>}
        <button className="btn primary block lg" disabled={!name.trim()}>開始叫車</button>
      </form>
    </div>
  );
}

function RideScreen({ cfg, places, order, setOrder, toast }: { cfg: AppConfig; places: Array<Place & { name: string }>; order: Order | null; setOrder: (o: Order | null) => void; toast: (t: string) => void }) {
  const [pickup, setPickup] = useState<Place | null>(null);
  const [dropoff, setDropoff] = useState<Place | null>(null);
  const [note, setNote] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [pickMode, setPickMode] = useState<'pickup' | 'dropoff' | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    setQuote(null);
    if (!pickup || !dropoff) return;
    api<Quote>(null, 'POST', '/api/quote', { pickup, dropoff }).then(setQuote).catch(() => {});
  }, [pickup, dropoff]);

  const area = cfg.serviceArea;
  const markers: MapMarker[] = useMemo(() => {
    const list: MapMarker[] = [];
    const o = order;
    const pu = o ? o.pickup : pickup;
    const dr = o ? o.dropoff : dropoff;
    const showPickup = !o || ['dispatching', 'accepted', 'arrived', 'no_driver'].includes(o.status);
    if (pu && showPickup) list.push({ id: 'pickup', kind: 'pickup', ...pu });
    if (dr) list.push({ id: 'dropoff', kind: 'dropoff', ...dr });
    if (o?.driver?.lat != null && o.driver.lng != null && ['accepted', 'arrived', 'on_trip'].includes(o.status)) {
      list.push({ id: 'car', kind: o.status === 'on_trip' ? 'carTrip' : 'carBusy', lat: o.driver.lat, lng: o.driver.lng, label: o.driver.plate });
    }
    return list;
  }, [order, pickup, dropoff]);
  const fitKey = `${order?.id ?? 'new'}:${order?.status ?? ''}:${pickup?.lat},${dropoff?.lat}`;

  function onMapClick(p: LatLng) {
    if (!pickMode) return;
    const place = { ...p, address: pickMode === 'pickup' ? '地圖上選的上車點' : '地圖上選的目的地' };
    api<{ address: string | null }>(null, 'GET', `/api/geo/reverse?lat=${p.lat}&lng=${p.lng}`)
      .then((r) => {
        const withAddr = r.address ? { ...place, address: r.address } : place;
        if (pickMode === 'pickup') setPickup(withAddr);
        else setDropoff(withAddr);
      })
      .catch(() => (pickMode === 'pickup' ? setPickup(place) : setDropoff(place)));
    setPickMode(null);
  }

  async function call(p = pickup, d = dropoff, n = note) {
    if (!p) return setErr('請先選上車地點');
    setErr('');
    setBusy(true);
    try {
      const r = await api<{ order: Order }>('passenger', 'POST', '/api/orders', { pickup: p, dropoff: d, note: n, paymentMethod: 'cash' });
      setOrder(r.order);
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!order) return;
    setBusy(true);
    try {
      const r = await api<{ order: Order }>('passenger', 'POST', `/api/orders/${order.id}/cancel`, { reason: '乘客取消' });
      setOrder(r.order);
    } catch (x: any) {
      toast(x.message);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setOrder(null);
    setPickup(null);
    setDropoff(null);
    setNote('');
  }

  let sheet: JSX.Element;
  if (!order || order.status === 'cancelled') {
    sheet = (
      <>
        {order?.status === 'cancelled' && (
          <div className="panel sunk"><b>這次叫車已取消</b>{order.cancelledBy === 'admin' && <span className="fine">客服取消：{order.cancelReason}</span>}<button className="btn sm" onClick={reset}>知道了</button></div>
        )}
        <PlacePicker id="pickup" label="上車地點" value={pickup} onChange={setPickup} places={places} near={area} allowCurrent onPickOnMap={() => setPickMode('pickup')} />
        <PlacePicker id="dropoff" label="目的地（可以不填，上車再跟司機說）" value={dropoff} onChange={setDropoff} places={places} near={pickup ?? area} optional onPickOnMap={() => setPickMode('dropoff')} />
        {quote?.fare != null && (
          <div className="row between">
            <div><div className="lbl">預估車資</div><span className="big">{quote.fare}</span> 元</div>
            <div className="fine" style={{ textAlign: 'right' }}>{km(quote.distanceM)}<br />車程約 {minutes(quote.durationS)}</div>
          </div>
        )}
        <label className="field" htmlFor="note"><span>給司機的備註</span><input id="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="例如：在 7-11 門口、有行李、帶寵物" /></label>
        <p className="fine">付款方式：現金（下車時付給司機，以跳表金額為準）</p>
        {err && <p className="err">{err}</p>}
        <button className="btn primary block lg" onClick={() => call()} disabled={busy || !pickup}>{busy ? '叫車中…' : '叫車'}</button>
      </>
    );
  } else if (order.status === 'dispatching') {
    const left = Math.max(0, Math.round((new Date(order.dispatchDeadline).getTime() - now) / 1000));
    sheet = (
      <>
        <div className="row"><span className="spinner" aria-hidden="true" /><div><div className="headline">正在幫你找司機</div><p className="fine">{order.dispatchMode === 'broadcast' ? '已通知附近的司機' : '正在詢問最近的司機'}，最多再等 {left} 秒</p></div></div>
        <RouteBox order={order} />
        <button className="btn block" onClick={cancel} disabled={busy}>取消叫車</button>
      </>
    );
  } else if (order.status === 'no_driver') {
    sheet = (
      <>
        <div className="headline">附近暫時沒有空車</div>
        <p className="fine">可以再叫一次，或打客服電話 {cfg.supportPhone} 由客服幫你安排。</p>
        <RouteBox order={order} />
        <button className="btn primary block lg" disabled={busy} onClick={() => call(order.pickup, order.dropoff, order.note)}>再叫一次</button>
        <button className="btn block" onClick={reset}>修改地點</button>
        {err && <p className="err">{err}</p>}
      </>
    );
  } else if (['accepted', 'arrived', 'on_trip'].includes(order.status)) {
    const d = order.driver!;
    const target = order.status === 'on_trip' ? order.dropoff : order.pickup;
    const eta = d?.lat != null && d.lng != null && target ? etaSeconds({ lat: d.lat, lng: d.lng }, target) : null;
    sheet = (
      <>
        <div>
          <div className="headline">{order.status === 'accepted' ? '司機正在前往上車點' : order.status === 'arrived' ? '司機已抵達，請上車' : '行程中'}</div>
          {order.status === 'accepted' && eta != null && <div className="eta">約 {minutes(eta)}抵達</div>}
          {order.status === 'on_trip' && eta != null && <div className="eta">約 {minutes(eta)}到達目的地</div>}
        </div>
        <div className="row">
          <div className="avatar">{d.name.slice(0, 1)}</div>
          <div className="grow stack sm">
            <b>{d.name} {d.rating != null && <span className="fine">★ {d.rating}</span>}</b>
            <span className="fine">{[d.carColor, d.carModel].filter(Boolean).join(' ')}</span>
            <span><span className="plate">{d.plate}</span></span>
          </div>
        </div>
        <div className="row">
          {d.phone && <a className="btn grow" href={`tel:${d.phone}`}>打給司機</a>}
          {order.status !== 'on_trip' && <button className="btn grow danger" onClick={cancel} disabled={busy}>取消叫車</button>}
        </div>
        <RouteBox order={order} />
      </>
    );
  } else {
    sheet = <Completed order={order} onDone={reset} toast={toast} />;
  }

  return (
    <div className="app-body">
      <div className="app-map">
        <MapView center={area} zoom={area.zoom} markers={markers} fitKey={fitKey} onMapClick={onMapClick} />
        {pickMode && <div className="map-hint">點地圖選{pickMode === 'pickup' ? '上車地點' : '目的地'}</div>}
      </div>
      <div className="sheet">{sheet}</div>
    </div>
  );
}

function RouteBox({ order }: { order: Order }) {
  return (
    <div className="panel sunk route">
      <div className="route-line"><span className="dot" /><span>{order.pickup.address}</span></div>
      {order.dropoff && <div className="route-line"><span className="dot down" /><span>{order.dropoff.address}</span></div>}
      {order.note && <span className="fine">備註：{order.note}</span>}
      {order.estFare != null && <span className="fine">預估車資 {order.estFare} 元 · {PAYMENT[order.paymentMethod]}</span>}
    </div>
  );
}

function Completed({ order, onDone, toast }: { order: Order; onDone: () => void; toast: (t: string) => void }) {
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [feedback, setFeedback] = useState('');
  const [showFeedback, setShowFeedback] = useState(false);

  async function submit() {
    try {
      if (rating) await api('passenger', 'POST', `/api/orders/${order.id}/rate`, { rating, comment });
      if (feedback.trim().length >= 5) await api('passenger', 'POST', '/api/complaints', { orderId: order.id, content: feedback });
      toast('謝謝你的回饋');
      onDone();
    } catch (x: any) {
      toast(x.message);
    }
  }

  return (
    <div className="stack" style={{ alignItems: 'stretch' }}>
      <div className="stack sm" style={{ alignItems: 'center', textAlign: 'center' }}>
        <span className="fine">行程完成</span>
        <span className="big">{money(order.finalFare)}<span className="fine"> 元</span></span>
        <span className="fine">{order.paymentMethod === 'cash' ? '請付現金給司機' : `以 ${PAYMENT[order.paymentMethod]} 付款`}</span>
        <span className="fine" style={{ marginTop: 8 }}>幫 {order.driver?.name} 評分</span>
        <div className="stars">
          {[1, 2, 3, 4, 5].map((n) => <button key={n} aria-label={`${n} 顆星`} aria-pressed={n <= rating} onClick={() => setRating(n)}>★</button>)}
        </div>
      </div>
      {rating > 0 && <label className="field" htmlFor="rate-comment"><span>想對司機說的話（選填）</span><input id="rate-comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} /></label>}
      {!showFeedback ? (
        <button className="btn sm" onClick={() => setShowFeedback(true)}>有問題要反映（遺失物品、申訴）</button>
      ) : (
        <label className="field" htmlFor="feedback"><span>請描述狀況，客服會盡快聯絡你</span><textarea id="feedback" value={feedback} onChange={(e) => setFeedback(e.target.value)} maxLength={2000} /></label>
      )}
      <button className="btn primary block lg" onClick={submit}>{rating || feedback ? '送出' : '完成'}</button>
    </div>
  );
}

function History({ onLogout, supportPhone }: { onLogout: () => void; supportPhone: string }) {
  const [orders, setOrders] = useState<Order[] | null>(null);
  useEffect(() => {
    api<{ orders: Order[] }>('passenger', 'GET', '/api/orders').then((r) => setOrders(r.orders)).catch(() => setOrders([]));
  }, []);
  return (
    <div className="sheet" style={{ flex: 1 }}>
      <h2 style={{ fontSize: 17 }}>叫車紀錄</h2>
      {orders === null ? <div className="spinner" /> : orders.length === 0 ? <p className="fine">還沒有叫車紀錄。</p> : (
        <div className="list">
          {orders.map((o) => (
            <div key={o.id} className="stack sm">
              <div className="row between"><span className="fine mono">{dateTime(o.createdAt)}</span><span className={`pill ${STATUS[o.status].tone}`}>{STATUS[o.status].text}</span></div>
              <div>{o.pickup.address}{o.dropoff && ` → ${o.dropoff.address}`}</div>
              {o.finalFare != null && <span className="fine">車資 {o.finalFare} 元</span>}
            </div>
          ))}
        </div>
      )}
      <p className="fine">客服電話：{supportPhone}</p>
      <button className="btn" onClick={onLogout}>登出</button>
    </div>
  );
}
