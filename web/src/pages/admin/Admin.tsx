import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useToast } from '../../components/Toast';
import { api, getToken, setToken } from '../../lib/api';
import { useSocket } from '../../lib/socket';
import type { Order } from '../../lib/format';
import { Complaints } from './Complaints';
import { Dashboard, type DriverRow } from './Dashboard';
import { Drivers } from './Drivers';
import { Orders } from './Orders';
import { SettingsPage } from './Settings';

export interface Overview {
  stats: { active: number; completedToday: number; noDriverToday: number; cancelledToday: number; fareToday: number; commissionToday: number; pendingDrivers: number; openComplaints: number };
  drivers: DriverRow[];
  activeOrders: Order[];
}

export default function Admin() {
  const [authed, setAuthed] = useState(Boolean(getToken('admin')));
  const [overview, setOverview] = useState<Overview | null>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      setOverview(await api<Overview>('admin', 'GET', '/api/admin/overview'));
    } catch (e: any) {
      if (e.status === 401 || e.status === 403) setAuthed(false);
    }
  }, []);

  useEffect(() => {
    if (!authed) return;
    load();
    const t = window.setInterval(load, 30000);
    return () => window.clearInterval(t);
  }, [authed, load]);

  const { connected } = useSocket('admin', authed, {
    connect: () => load(),
    'admin:order': (o: Order) => {
      setOverview((ov) => {
        if (!ov) return ov;
        const active = ['dispatching', 'accepted', 'arrived', 'on_trip'].includes(o.status);
        const prev = ov.activeOrders.find((x) => x.id === o.id);
        const rest = ov.activeOrders.filter((x) => x.id !== o.id);
        if (!active && prev) window.setTimeout(load, 300); // 訂單結束，重新抓今日統計
        // 同步更新地圖上司機的狀態顏色
        const drivers = ov.drivers.map((d) => {
          if (active && d.id === o.driverId) return { ...d, currentOrderId: o.id, orderStatus: o.status };
          if (d.currentOrderId === o.id && (!active || d.id !== o.driverId)) return { ...d, currentOrderId: null, orderStatus: null };
          return d;
        });
        return { ...ov, drivers, activeOrders: active ? [o, ...rest].sort((a, b) => b.id - a.id) : rest };
      });
    },
    'admin:driver': (d: DriverRow) => {
      setOverview((ov) => {
        if (!ov || !d) return ov;
        const rest = ov.drivers.filter((x) => x.id !== d.id);
        const show = d.status === 'approved' && (d.online || d.currentOrderId);
        return { ...ov, drivers: show ? [...rest, { ...d, fresh: true }] : rest };
      });
    },
  });

  if (!authed) return <AdminLogin onDone={() => setAuthed(true)} />;

  const s = overview?.stats;
  return (
    <div className="admin">
      <nav>
        <div className="brand">府城派車 後台</div>
        <NavLink to="/admin" end>即時看板</NavLink>
        <NavLink to="/admin/orders">訂單</NavLink>
        <NavLink to="/admin/drivers">司機{s?.pendingDrivers ? <span className="pill warn">{s.pendingDrivers} 待審</span> : null}</NavLink>
        <NavLink to="/admin/complaints">申訴{s?.openComplaints ? <span className="pill warn">{s.openComplaints}</span> : null}</NavLink>
        <NavLink to="/admin/settings">設定</NavLink>
        <a href="#logout" onClick={(e) => { e.preventDefault(); setToken('admin', null); setAuthed(false); }}>登出</a>
        {!connected && <span className="fine" style={{ padding: '8px 12px' }}>即時連線中斷，重新連線中…</span>}
      </nav>
      <main>
        <Routes>
          <Route index element={overview ? <Dashboard overview={overview} reload={load} toast={toast.show} /> : <div className="spinner" />} />
          <Route path="orders" element={<Orders toast={toast.show} />} />
          <Route path="drivers" element={<Drivers toast={toast.show} onChanged={load} />} />
          <Route path="complaints" element={<Complaints toast={toast.show} onChanged={load} />} />
          <Route path="settings" element={<SettingsPage toast={toast.show} />} />
          <Route path="*" element={<Navigate to="/admin" replace />} />
        </Routes>
      </main>
      {toast.node}
    </div>
  );
}

function AdminLogin({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const r = await api<{ token: string }>(null, 'POST', '/api/auth/admin', { username, password });
      setToken('admin', r.token);
      onDone();
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="center-page">
      <form className="login-card" onSubmit={submit}>
        <div className="brand" style={{ fontSize: 24 }}>府城派車 後台</div>
        <label className="field" htmlFor="adm-user"><span>帳號</span><input id="adm-user" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required /></label>
        <label className="field" htmlFor="adm-pass"><span>密碼</span><input id="adm-pass" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        {err && <p className="err">{err}</p>}
        <button className="btn primary block lg" disabled={busy}>{busy ? '登入中…' : '登入'}</button>
      </form>
    </div>
  );
}
