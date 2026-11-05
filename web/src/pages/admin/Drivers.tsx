import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { dateTime, money } from '../../lib/format';

const STATUS_TEXT: Record<string, [string, string]> = { pending: ['待審核', 'warn'], approved: ['已通過', 'go'], suspended: ['停權', 'danger'] };

export function Drivers({ toast, onChanged: notifyParent }: { toast: (t: string) => void; onChanged: () => void }) {
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [list, setList] = useState<any[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    if (status) p.set('status', status);
    if (q.trim()) p.set('q', q.trim());
    try {
      setList((await api<{ drivers: any[] }>('admin', 'GET', `/api/admin/drivers?${p}`)).drivers);
    } catch (x: any) {
      toast(x.message);
    }
  }, [status, q, toast]);
  useEffect(() => {
    load();
  }, [load]);

  const expired = (d?: string | null) => d && new Date(d) < new Date();

  return (
    <>
      <h1 style={{ fontSize: 20 }}>司機</h1>
      <div className="card">
        <div className="row wrap">
          <div className="seg" role="group" aria-label="篩選狀態">
            {[['', '全部'], ['pending', '待審核'], ['approved', '已通過'], ['suspended', '停權']].map(([v, t]) => (
              <button key={v} aria-pressed={status === v} onClick={() => setStatus(v)}>{t}</button>
            ))}
          </div>
          <input aria-label="搜尋司機" placeholder="搜尋姓名、電話、車牌" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 260 }} />
        </div>
        {!list ? <div className="spinner" /> : list.length === 0 ? <p className="fine">沒有符合的司機。</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>司機</th><th>車牌</th><th>證件</th><th>狀態</th><th>線上</th><th>今日</th><th>評分</th><th>點數</th></tr></thead>
              <tbody>
                {list.map((d) => (
                  <tr key={d.id} className="clickable" onClick={() => setOpenId(d.id)}>
                    <td>{d.name}<div className="fine mono">{d.phone}</div></td>
                    <td><span className="plate">{d.plate}</span><div className="fine">{d.carColor} {d.carModel}</div></td>
                    <td className="fine">駕照 {d.licenseNo}<br />登記證 {d.permitNo}{expired(d.permitExpiresOn) && <span className="pill danger">已過期</span>}<br />{d.insuranceExpiresOn && <>保險到 {d.insuranceExpiresOn.slice(0, 10)}{expired(d.insuranceExpiresOn) && <span className="pill danger">已過期</span>}</>}</td>
                    <td><span className={`pill ${STATUS_TEXT[d.status][1]}`}>{STATUS_TEXT[d.status][0]}</span></td>
                    <td>{d.currentOrderId ? <span className="pill info">載客 #{d.currentOrderId}</span> : d.online ? <span className="pill go">上線</span> : <span className="fine">離線</span>}</td>
                    <td className="mono">{d.todayCount}</td>
                    <td className="mono">{d.rating ?? '—'}</td>
                    <td className="mono" style={{ color: d.points < 100 ? 'var(--warn)' : undefined }}>{money(d.points)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {openId && <DriverDrawer id={openId} onClose={() => setOpenId(null)} onChanged={() => { load(); notifyParent(); }} toast={toast} />}
    </>
  );
}

function DriverDrawer({ id, onClose, onChanged, toast }: { id: number; onClose: () => void; onChanged: () => void; toast: (t: string) => void }) {
  const [d, setD] = useState<{ driver: any; ledger: any[] } | null>(null);
  const [note, setNote] = useState('');
  const [delta, setDelta] = useState('');
  const [pNote, setPNote] = useState('');
  const load = useCallback(() => api('admin', 'GET', `/api/admin/drivers/${id}`).then(setD).catch((x) => toast(x.message)), [id, toast]);
  useEffect(() => {
    load();
  }, [load]);

  async function setStatus(status: string) {
    try {
      await api('admin', 'POST', `/api/admin/drivers/${id}/status`, { status, note });
      toast(status === 'approved' ? '已通過審核' : status === 'suspended' ? '已停權' : '已改為待審核');
      setNote('');
      await load();
      onChanged();
    } catch (x: any) {
      toast(x.message);
    }
  }
  async function points(sign: 1 | -1) {
    const n = parseInt(delta, 10);
    if (!n) return;
    try {
      await api('admin', 'POST', `/api/admin/drivers/${id}/points`, { delta: sign * n, reason: sign > 0 ? 'topup' : 'adjust', note: pNote });
      toast(sign > 0 ? `已儲值 ${n} 點` : `已扣除 ${n} 點`);
      setDelta('');
      setPNote('');
      await load();
      onChanged();
    } catch (x: any) {
      toast(x.message);
    }
  }

  if (!d) return <aside className="drawer"><div className="spinner" /></aside>;
  const v = d.driver;
  const REASON: Record<string, string> = { topup: '儲值', commission: '抽成', adjust: '調整', refund: '退還' };
  return (
    <aside className="drawer" aria-label={`司機 ${v.name}`}>
      <div className="row between"><h2 style={{ fontSize: 18 }}>{v.name}</h2><button className="btn sm" onClick={onClose}>關閉</button></div>
      <div className="panel sunk stack sm">
        <div>電話：<span className="mono">{v.phone}</span></div>
        <div>車輛：<span className="plate">{v.plate}</span> {v.carColor} {v.carModel}</div>
        <div>職業駕照：{v.licenseNo}</div>
        <div>執業登記證：{v.permitNo}{v.permitExpiresOn && `（到期 ${String(v.permitExpiresOn).slice(0, 10)}）`}</div>
        <div>旅客責任險到期：{v.insuranceExpiresOn ? String(v.insuranceExpiresOn).slice(0, 10) : '未填'}</div>
        <div>狀態：{STATUS_TEXT[v.status][0]}{v.reviewNote && `（${v.reviewNote}）`}</div>
      </div>
      <p className="fine">審核前請核對實體證件與照片，並確認車輛未加入其他派遣業者。</p>
      <label className="field" htmlFor="dv-note"><span>審核備註（司機看得到）</span><input id="dv-note" value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="row wrap">
        {v.status !== 'approved' && <button className="btn sm primary" onClick={() => setStatus('approved')}>通過審核</button>}
        {v.status !== 'suspended' && <button className="btn sm danger" onClick={() => setStatus('suspended')}>停權</button>}
        {v.status === 'suspended' && <button className="btn sm" onClick={() => setStatus('pending')}>改回待審核</button>}
      </div>
      <h3 style={{ fontSize: 15 }}>點數：{money(v.points)}</h3>
      <div className="row wrap">
        <input aria-label="點數" inputMode="numeric" placeholder="點數" value={delta} onChange={(e) => setDelta(e.target.value.replace(/\D/g, ''))} style={{ width: 110 }} />
        <input aria-label="點數備註" placeholder="備註，例如：現金儲值" value={pNote} onChange={(e) => setPNote(e.target.value)} style={{ flex: 1, minWidth: 140 }} />
      </div>
      <div className="row"><button className="btn sm primary" onClick={() => points(1)} disabled={!delta}>儲值</button><button className="btn sm" onClick={() => points(-1)} disabled={!delta}>扣除</button></div>
      <table>
        <thead><tr><th>時間</th><th>項目</th><th>點數</th><th>餘額</th></tr></thead>
        <tbody>
          {d.ledger.map((l) => (
            <tr key={l.id}><td className="mono nowrap">{dateTime(l.createdAt)}</td><td>{REASON[l.reason]}{l.orderId && ` #${l.orderId}`}<div className="fine">{l.note}{l.adminName && ` · ${l.adminName}`}</div></td><td className="mono">{l.delta > 0 ? '+' : ''}{l.delta}</td><td className="mono">{l.balanceAfter}</td></tr>
          ))}
        </tbody>
      </table>
    </aside>
  );
}
