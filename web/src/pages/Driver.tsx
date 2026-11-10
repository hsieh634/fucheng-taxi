import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapView, type MapMarker } from '../components/MapView';
import { PhoneLogin } from '../components/PhoneLogin';
import { useToast } from '../components/Toast';
import { api, getToken, setToken } from '../lib/api';
import { PAYMENT, STATUS, dateTime, km, money, navUrl, type LatLng, type Offer, type Order } from '../lib/format';
import { useSocket } from '../lib/socket';

interface Me {
  id: number;
  name: string;
  phone: string;
  registered: boolean;
  plate?: string;
  carModel?: string;
  carColor?: string;
  licenseNo?: string;
  permitNo?: string;
  permitExpiresOn?: string | null;
  insuranceExpiresOn?: string | null;
  status?: 'pending' | 'approved' | 'suspended';
  reviewNote?: string;
  points?: number;
  rating?: number | null;
  online?: boolean;
  currentOrderId?: number | null;
}
interface State { me: Me; currentOrder: Order | null; offers: Offer[]; today: { count: number; fare: number } }

const DEFAULT_CENTER = { lat: 22.9971, lng: 120.2126 };

export default function Driver() {
  const [authed, setAuthed] = useState(Boolean(getToken('driver')));
  const [state, setState] = useState<State | null>(null);
  const [tab, setTab] = useState<'work' | 'history' | 'profile'>('work');
  const [pos, setPos] = useState<LatLng | null>(null);
  const [gpsErr, setGpsErr] = useState('');
  const toast = useToast();
  const audio = useRef<AudioContext | null>(null);
  const [testMode, setTestMode] = useState(false);
  const manual = useRef(false);
  const posRef = useRef<LatLng | null>(null);
  posRef.current = pos;

  useEffect(() => {
    api<{ testMode?: boolean }>(null, 'GET', '/api/config').then((c) => setTestMode(Boolean(c.testMode))).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    try {
      setState(await api<State>('driver', 'GET', '/api/driver/state'));
    } catch (e: any) {
      if (e.status === 401 || e.status === 403) {
        setToken('driver', null);
        setAuthed(false);
      }
    }
  }, []);

  useEffect(() => {
    if (authed) load();
  }, [authed, load]);

  const beep = useCallback(() => {
    const ctx = audio.current;
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const [i, f] of [880, 1175, 880].entries()) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.25, t + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.18 + 0.16);
      o.connect(g).connect(ctx.destination);
      o.start(t + i * 0.18);
      o.stop(t + i * 0.18 + 0.17);
    }
    navigator.vibrate?.([200, 100, 200]);
  }, []);

  const { connected, socket } = useSocket('driver', authed, {
    connect: () => load(),
    'offer:new': (o: Offer) => {
      setState((s) => (s && !s.offers.some((x) => x.orderId === o.orderId) ? { ...s, offers: [...s.offers, o] } : s));
      beep();
    },
    'offer:closed': (p: { orderId: number; reason: string }) => {
      setState((s) => {
        if (!s || !s.offers.some((x) => x.orderId === p.orderId)) return s;
        if (p.reason === 'taken') toast.show(`#${p.orderId} 已被其他司機接走`);
        if (p.reason === 'cancelled') toast.show(`#${p.orderId} 乘客取消了`);
        return { ...s, offers: s.offers.filter((x) => x.orderId !== p.orderId) };
      });
    },
    'order:update': (o: Order) => {
      setState((s) => {
        if (!s) return s;
        const mine = o.driverId === s.me.id && ['accepted', 'arrived', 'on_trip'].includes(o.status);
        if (mine) return { ...s, currentOrder: o, offers: [] };
        if (s.currentOrder?.id === o.id) {
          if (o.status === 'cancelled') toast.show('乘客取消了這趟行程');
          return { ...s, currentOrder: null, me: { ...s.me, currentOrderId: null } };
        }
        return s;
      });
    },
    'driver:points': (p: { points: number }) => setState((s) => (s ? { ...s, me: { ...s.me, points: p.points } } : s)),
    'driver:me': () => load(),
  });

  const me = state?.me;
  const tracking = Boolean(me?.registered && me.status === 'approved' && (me.online || state?.currentOrder));

  // 定位：上線或有進行中訂單時持續回傳
  const lastSent = useRef(0);
  const sendLocation = useCallback(
    (here: LatLng, heading: number | null = null) => {
      const payload = { ...here, heading };
      if (socket.current?.connected) socket.current.emit('location', payload);
      else api('driver', 'POST', '/api/driver/location', payload).catch(() => {});
    },
    [socket],
  );

  useEffect(() => {
    if (!tracking) return;
    if (!navigator.geolocation) {
      setGpsErr(testMode ? '' : '這支手機不支援定位，無法接單');
      return;
    }
    const id = navigator.geolocation.watchPosition(
      (p) => {
        if (manual.current) return; // 測試模式下手動設定的位置優先
        setGpsErr('');
        const here = { lat: p.coords.latitude, lng: p.coords.longitude };
        setPos(here);
        const now = Date.now();
        if (now - lastSent.current < 4000) return;
        lastSent.current = now;
        sendLocation(here, Number.isFinite(p.coords.heading) ? p.coords.heading : null);
      },
      (e) => {
        if (manual.current) return;
        setGpsErr(e.code === 1 ? '請允許瀏覽器使用定位，否則收不到訂單' : '定位訊號不穩定');
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [tracking, sendLocation, testMode]);

  // 手動位置不會自己更新，每 30 秒重送一次，避免被系統當成「定位過舊」而收不到單
  useEffect(() => {
    if (!tracking || !testMode) return;
    if (manual.current && posRef.current) sendLocation(posRef.current); // 剛上線時馬上送一次
    const t = window.setInterval(() => {
      if (manual.current && posRef.current) sendLocation(posRef.current);
    }, 30000);
    return () => window.clearInterval(t);
  }, [tracking, testMode, sendLocation]);

  const setManualPosition = useCallback(
    (p: LatLng) => {
      manual.current = true;
      setPos(p);
      setGpsErr('');
      sendLocation(p);
    },
    [sendLocation],
  );

  // 上線時保持螢幕常亮
  useEffect(() => {
    if (!tracking || !('wakeLock' in navigator)) return;
    let lock: any = null;
    const request = () => (navigator as any).wakeLock.request('screen').then((l: any) => (lock = l)).catch(() => {});
    request();
    const onVis = () => document.visibilityState === 'visible' && request();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      lock?.release?.();
    };
  }, [tracking]);

  if (!authed) return <PhoneLogin as="driver" title="司機登入" subtitle="用手機號碼登入。第一次使用請登入後填寫車輛和證件資料，審核通過就能接單。" onDone={() => setAuthed(true)} />;
  if (!state || !me) return <div className="center-page"><div className="spinner" aria-label="載入中" /></div>;

  const logout = () => {
    setToken('driver', null);
    setAuthed(false);
    setState(null);
  };

  if (!me.registered || tab === 'profile') {
    return (
      <div className="app">
        <header className="topbar"><span className="brand">府城派車 司機</span>{me.registered && <button className="btn sm" onClick={() => setTab('work')}>返回</button>}</header>
        <ProfileForm me={me} onSaved={() => { load(); setTab('work'); }} onLogout={logout} />
      </div>
    );
  }

  async function toggleOnline() {
    if (!audio.current) {
      try {
        audio.current = new AudioContext();
      } catch {
        /* 不支援音效 */
      }
    }
    audio.current?.resume();
    try {
      const r = await api<{ me: Me }>('driver', 'POST', '/api/driver/online', { online: !me!.online });
      setState((s) => (s ? { ...s, me: r.me } : s));
      toast.show(r.me.online ? '已上線，有新訂單會響鈴' : '已下線');
    } catch (x: any) {
      toast.show(x.message);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="row">
          <div className="avatar" style={{ width: 36, height: 36, fontSize: 15 }}>{me.name.slice(0, 1)}</div>
          <div className="stack sm" style={{ gap: 0 }}><b>{me.name}</b><span className="plate">{me.plate}</span></div>
        </div>
        {me.status === 'approved' && (
          <button className="switch" aria-pressed={Boolean(me.online)} onClick={toggleOnline} disabled={Boolean(state.currentOrder) && me.online}>
            <span className="knob" />{me.online ? '上線中' : '離線'}
          </button>
        )}
      </header>
      {!connected && <div className="banner">連線中斷，正在重新連線…</div>}
      {gpsErr && <div className="banner">{gpsErr}</div>}
      <div className="stats3">
        <div><span className="lbl">點數餘額</span><b className="num">{money(me.points)}</b></div>
        <div><span className="lbl">今日單數</span><b className="num">{state.today.count}</b></div>
        <div><span className="lbl">今日車資</span><b className="num">{money(state.today.fare)}</b></div>
      </div>
      {tab === 'work' ? (
        me.status !== 'approved' ? (
          <div className="sheet">
            <div className="headline">{me.status === 'pending' ? '資料審核中' : '帳號已停權'}</div>
            <p className="fine">{me.status === 'pending' ? '客服會核對你的職業駕照、執業登記證和保險，通過後就能上線接單。' : '如有疑問請聯絡客服。'}</p>
            {me.reviewNote && <p className="fine">客服備註：{me.reviewNote}</p>}
            <button className="btn" onClick={() => setTab('profile')}>查看或修改資料</button>
          </div>
        ) : (
          <Work state={state} pos={pos} setState={setState} toast={toast.show} onMapClick={testMode ? setManualPosition : undefined} />
        )
      ) : (
        <DriverHistory />
      )}
      <nav className="tabs">
        <button aria-current={tab === 'work' ? 'page' : undefined} onClick={() => setTab('work')}>接單</button>
        <button aria-current={tab === 'history' ? 'page' : undefined} onClick={() => setTab('history')}>紀錄</button>
        <button onClick={() => setTab('profile')}>我的資料</button>
      </nav>
      {toast.node}
    </div>
  );
}

function Work({ state, pos, setState, toast, onMapClick }: { state: State; pos: LatLng | null; setState: (fn: (s: State | null) => State | null) => void; toast: (t: string) => void; onMapClick?: (p: LatLng) => void }) {
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [fare, setFare] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, []);

  const o = state.currentOrder;
  const offers = state.offers.filter((x) => new Date(x.expiresAt).getTime() > now);

  const markers: MapMarker[] = useMemo(() => {
    const list: MapMarker[] = [];
    if (pos) list.push({ id: 'me', kind: 'me', ...pos });
    if (o) {
      if (o.status !== 'on_trip') list.push({ id: 'pickup', kind: 'pickup', ...o.pickup });
      if (o.dropoff) list.push({ id: 'dropoff', kind: 'dropoff', ...o.dropoff });
    } else {
      for (const f of offers) list.push({ id: `offer-${f.orderId}`, kind: 'pickup', ...f.pickup, label: `#${f.orderId}` });
    }
    return list;
  }, [pos, o, offers]);
  const fitKey = `${o?.id ?? ''}:${o?.status ?? ''}:${offers.map((x) => x.orderId).join(',')}:${pos ? 'p' : ''}`;

  async function act(fn: () => Promise<any>) {
    setBusy(true);
    try {
      await fn();
    } catch (x: any) {
      toast(x.message);
    } finally {
      setBusy(false);
    }
  }

  const accept = (id: number) =>
    act(async () => {
      try {
        const r = await api<{ order: Order }>('driver', 'POST', `/api/driver/offers/${id}/accept`);
        setState((s) => (s ? { ...s, currentOrder: r.order, offers: [], me: { ...s.me, currentOrderId: r.order.id } } : s));
        toast('接單成功，請前往上車點');
      } catch (x: any) {
        setState((s) => (s ? { ...s, offers: s.offers.filter((f) => f.orderId !== id) } : s));
        throw x;
      }
    });
  const decline = (id: number) =>
    act(async () => {
      setState((s) => (s ? { ...s, offers: s.offers.filter((f) => f.orderId !== id) } : s));
      await api('driver', 'POST', `/api/driver/offers/${id}/decline`);
    });
  const step = (path: string, body?: unknown) =>
    act(async () => {
      const r = await api<{ order: Order }>('driver', 'POST', `/api/driver/orders/${o!.id}/${path}`, body);
      if (['completed', 'dispatching', 'cancelled'].includes(r.order.status)) {
        setState((s) => (s ? { ...s, currentOrder: null, me: { ...s.me, currentOrderId: null } } : s));
        if (r.order.status === 'completed') {
          toast(`完成！扣點 ${r.order.commissionPoints}`);
          setState((s) => (s ? { ...s, today: { count: s.today.count + 1, fare: s.today.fare + (r.order.finalFare ?? 0) } } : s));
        }
        setFare('');
        setCancelling(false);
      } else {
        setState((s) => (s ? { ...s, currentOrder: r.order } : s));
      }
    });

  let sheet: JSX.Element;
  if (o) {
    const target = o.status === 'on_trip' ? o.dropoff : o.pickup;
    sheet = (
      <>
        <div className="row between"><span className={`pill ${STATUS[o.status].tone}`}>{STATUS[o.status].text}</span><span className="fine mono">#{o.id}</span></div>
        <div>
          <div className="lbl">{o.status === 'on_trip' ? '目的地' : '上車地點'}</div>
          <div className="headline">{target ? target.address : '請詢問乘客目的地'}</div>
        </div>
        <div className="row">
          <div className="avatar">{o.passengerName.slice(0, 1) || '客'}</div>
          <div className="grow stack sm"><b>{o.passengerName || '乘客'}</b><span className="fine">{PAYMENT[o.paymentMethod]}{o.estFare != null && ` · 預估 ${o.estFare} 元`}</span></div>
          {o.passengerPhone && <a className="btn sm" href={`tel:${o.passengerPhone}`}>撥打</a>}
        </div>
        {o.note && <div className="panel sunk"><span>備註：{o.note}</span></div>}
        {target && <a className="btn block" href={navUrl(target)} target="_blank" rel="noreferrer">開啟導航</a>}
        {o.status === 'accepted' && <button className="btn primary block lg" disabled={busy} onClick={() => step('arrive')}>我已抵達上車點</button>}
        {o.status === 'arrived' && <button className="btn primary block lg" disabled={busy} onClick={() => step('start')}>乘客已上車，開始行程</button>}
        {o.status === 'on_trip' && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); step('complete', { finalFare: Number(fare) }); }}>
            <label className="field" htmlFor="final-fare"><span>跳表金額（元）</span><input id="final-fare" inputMode="numeric" value={fare} onChange={(e) => setFare(e.target.value.replace(/\D/g, ''))} placeholder={o.estFare ? String(o.estFare) : ''} required /></label>
            <button className="btn primary block lg" disabled={busy || !fare}>完成行程，收款 {fare || '—'} 元</button>
          </form>
        )}
        {o.status !== 'on_trip' && !cancelling && <button className="btn sm danger" onClick={() => setCancelling(true)}>無法前往（取消並改派）</button>}
        {cancelling && (
          <div className="panel stack">
            <label className="field" htmlFor="cancel-reason"><span>取消原因</span><input id="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例如：車子故障、乘客聯絡不上" /></label>
            <div className="row"><button className="btn grow" onClick={() => setCancelling(false)}>返回</button><button className="btn grow danger" disabled={busy || !reason.trim()} onClick={() => step('cancel', { reason })}>確定取消</button></div>
          </div>
        )}
      </>
    );
  } else if (!state.me.online) {
    sheet = <div className="stack"><div className="headline">目前離線</div><p className="fine">按右上角「上線」開始接單。上線後請保持這個畫面開著。</p></div>;
  } else if (offers.length === 0) {
    sheet = <div className="stack"><div className="headline">等待派單中</div><p className="fine">附近有新訂單時手機會響鈴並跳出來。請保持畫面開著、手機定位開啟。</p></div>;
  } else {
    sheet = (
      <div className="stack">
        {offers.map((f) => {
          const left = Math.max(0, new Date(f.expiresAt).getTime() - now);
          const total = f.mode === 'nearest' ? 15000 : 90000;
          return (
            <div key={f.orderId} className="panel alert">
              <div className="row between"><span className="pill warn">{f.mode === 'broadcast' ? '搶單' : '系統指派給你'} #{f.orderId}</span><span className="fine num">剩 {Math.ceil(left / 1000)} 秒</span></div>
              <div className="bar"><i style={{ width: `${Math.min(100, (left / total) * 100)}%` }} /></div>
              <div className="route">
                <div className="route-line"><span className="dot" /><b>{f.pickup.address}</b></div>
                {f.dropoff && <div className="route-line"><span className="dot down" /><span>{f.dropoff.address}</span></div>}
              </div>
              <span className="fine">距你 {km(f.distanceToPickupM)}{f.estDistanceM != null && ` · 行程 ${km(f.estDistanceM)}`}{f.estFare != null && ` · 預估 ${f.estFare} 元`} · {PAYMENT[f.paymentMethod]}</span>
              {f.note && <span className="fine">備註：{f.note}</span>}
              <div className="row"><button className="btn grow" disabled={busy} onClick={() => decline(f.orderId)}>略過</button><button className="btn primary grow lg" disabled={busy} onClick={() => accept(f.orderId)}>{f.mode === 'broadcast' ? '搶單' : '接單'}</button></div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="app-body">
      <div className="app-map">
        <MapView center={pos ?? DEFAULT_CENTER} markers={markers} fitKey={fitKey} onMapClick={onMapClick} />
        {onMapClick && <div className="map-hint">{pos ? '測試模式：點地圖可移動位置' : '測試模式：請點地圖設定位置'}</div>}
      </div>
      <div className="sheet">{sheet}</div>
    </div>
  );
}

function ProfileForm({ me, onSaved, onLogout }: { me: Me; onSaved: () => void; onLogout: () => void }) {
  const [f, setF] = useState({
    name: me.name ?? '',
    plate: me.plate ?? '',
    carModel: me.carModel ?? '',
    carColor: me.carColor ?? '',
    licenseNo: me.licenseNo ?? '',
    permitNo: me.permitNo ?? '',
    permitExpiresOn: me.permitExpiresOn?.slice(0, 10) ?? '',
    insuranceExpiresOn: me.insuranceExpiresOn?.slice(0, 10) ?? '',
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <form
      className="sheet"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr('');
        setBusy(true);
        try {
          await api('driver', 'PUT', '/api/driver/profile', { ...f, permitExpiresOn: f.permitExpiresOn || null, insuranceExpiresOn: f.insuranceExpiresOn || null });
          onSaved();
        } catch (x: any) {
          setErr(x.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="headline">{me.registered ? '我的資料' : '填寫司機資料'}</div>
      <p className="fine">{me.registered ? '修改車牌或證件號碼後需要重新審核。' : '送出後客服會審核，通過才能接單。'}</p>
      <label className="field" htmlFor="pf-name"><span>姓名</span><input id="pf-name" value={f.name} onChange={set('name')} required /></label>
      <label className="field" htmlFor="pf-plate"><span>車牌</span><input id="pf-plate" value={f.plate} onChange={set('plate')} placeholder="TDA-2561" required style={{ textTransform: 'uppercase' }} /></label>
      <div className="row">
        <label className="field grow" htmlFor="pf-model"><span>車型</span><input id="pf-model" value={f.carModel} onChange={set('carModel')} placeholder="Toyota Altis" /></label>
        <label className="field grow" htmlFor="pf-color"><span>顏色</span><input id="pf-color" value={f.carColor} onChange={set('carColor')} placeholder="黃色" /></label>
      </div>
      <label className="field" htmlFor="pf-license"><span>職業駕照號碼</span><input id="pf-license" value={f.licenseNo} onChange={set('licenseNo')} required /></label>
      <label className="field" htmlFor="pf-permit"><span>計程車駕駛人執業登記證號碼</span><input id="pf-permit" value={f.permitNo} onChange={set('permitNo')} required /></label>
      <div className="row">
        <label className="field grow" htmlFor="pf-permit-exp"><span>執業登記證到期日</span><input id="pf-permit-exp" type="date" value={f.permitExpiresOn} onChange={set('permitExpiresOn')} /></label>
        <label className="field grow" htmlFor="pf-ins-exp"><span>旅客責任險到期日</span><input id="pf-ins-exp" type="date" value={f.insuranceExpiresOn} onChange={set('insuranceExpiresOn')} /></label>
      </div>
      {err && <p className="err">{err}</p>}
      <button className="btn primary block lg" disabled={busy}>{busy ? '送出中…' : me.registered ? '儲存' : '送出審核'}</button>
      <button type="button" className="btn" onClick={onLogout}>登出</button>
    </form>
  );
}

function DriverHistory() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [ledger, setLedger] = useState<any[]>([]);
  useEffect(() => {
    api<{ orders: Order[] }>('driver', 'GET', '/api/driver/orders').then((r) => setOrders(r.orders)).catch(() => setOrders([]));
    api<{ entries: any[] }>('driver', 'GET', '/api/driver/ledger').then((r) => setLedger(r.entries)).catch(() => {});
  }, []);
  const REASON: Record<string, string> = { topup: '儲值', commission: '抽成', adjust: '調整', refund: '退還' };
  return (
    <div className="sheet" style={{ flex: 1 }}>
      <h2 style={{ fontSize: 17 }}>接單紀錄</h2>
      {orders === null ? <div className="spinner" /> : orders.length === 0 ? <p className="fine">還沒有接單紀錄。</p> : (
        <div className="list">
          {orders.map((o) => (
            <div key={o.id} className="stack sm">
              <div className="row between"><span className="fine mono">{dateTime(o.createdAt)} · #{o.id}</span><span className={`pill ${STATUS[o.status].tone}`}>{STATUS[o.status].text}</span></div>
              <div>{o.pickup.address}{o.dropoff && ` → ${o.dropoff.address}`}</div>
              {o.finalFare != null && <span className="fine">車資 {o.finalFare} 元 · 扣點 {o.commissionPoints}</span>}
            </div>
          ))}
        </div>
      )}
      <h2 style={{ fontSize: 17 }}>點數明細</h2>
      {ledger.length === 0 ? <p className="fine">沒有點數紀錄。</p> : (
        <div className="list">
          {ledger.map((l) => (
            <div key={l.id} className="row between">
              <div className="stack sm" style={{ gap: 0 }}><span>{REASON[l.reason] ?? l.reason}{l.orderId && ` #${l.orderId}`}</span><span className="fine">{dateTime(l.createdAt)} {l.note}</span></div>
              <div style={{ textAlign: 'right' }}><b className="mono" style={{ color: l.delta < 0 ? 'var(--danger)' : 'var(--go)' }}>{l.delta > 0 ? '+' : ''}{l.delta}</b><div className="fine mono">餘 {l.balanceAfter}</div></div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
