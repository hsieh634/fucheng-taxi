import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import type { LatLng, Place } from '../lib/format';

interface Props {
  label: string;
  value: Place | null;
  onChange: (p: Place | null) => void;
  places: Array<Place & { name: string }>;
  near?: LatLng | null;
  allowCurrent?: boolean;
  optional?: boolean;
  onPickOnMap?: () => void;
  id: string;
}

/** 選地點：搜尋（常用地點 + Google）、目前位置、在地圖上點選 */
export function PlacePicker({ label, value, onChange, places, near, allowCurrent, optional, onPickOnMap, id }: Props) {
  const [editing, setEditing] = useState(!value);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Array<Place & { name?: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const timer = useRef<number>();

  useEffect(() => {
    if (value) setEditing(false);
  }, [value]);

  useEffect(() => {
    window.clearTimeout(timer.current);
    if (!q.trim()) {
      setResults([]);
      return;
    }
    timer.current = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: q.trim() });
        if (near) {
          params.set('lat', String(near.lat));
          params.set('lng', String(near.lng));
        }
        const r = await api<{ results: Array<{ name: string; address: string; lat: number; lng: number }> }>(null, 'GET', `/api/geo/search?${params}`);
        setResults(r.results.map((x) => ({ ...x, address: x.name && !x.address.includes(x.name) ? `${x.name}（${x.address}）` : x.address || x.name })));
      } catch {
        setResults([]);
      }
    }, 350);
  }, [q, near]);

  async function useCurrent() {
    setErr('');
    if (!navigator.geolocation) return setErr('這支手機不支援定位');
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        let address = '目前位置';
        try {
          const r = await api<{ address: string | null }>(null, 'GET', `/api/geo/reverse?lat=${p.lat}&lng=${p.lng}`);
          if (r.address) address = r.address;
        } catch {
          /* 沒有地址也可以叫車 */
        }
        setBusy(false);
        onChange({ ...p, address });
      },
      () => {
        setBusy(false);
        setErr('無法取得定位，請確認已允許瀏覽器使用位置，或改用搜尋');
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  if (value && !editing) {
    return (
      <div className="field">
        <span>{label}</span>
        <div className="row">
          <div className="grow" style={{ fontWeight: 500 }}>{value.address}</div>
          <button className="btn sm" type="button" onClick={() => setEditing(true)}>修改</button>
          {optional && <button className="btn sm" type="button" onClick={() => onChange(null)}>清除</button>}
        </div>
      </div>
    );
  }

  // 常用地點清單只在點進輸入框後才展開，避免畫面太長
  const shown = q.trim() ? results : open ? places : [];
  return (
    <div className="field">
      <label htmlFor={id}><span className="lbl" style={{ fontSize: 13, fontWeight: 500 }}>{label}</span></label>
      <input id={id} value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => setOpen(true)} placeholder="輸入地址或地標，或點這裡看常用地點" autoComplete="off" />
      <div className="row wrap">
        {allowCurrent && <button className="btn sm" type="button" onClick={useCurrent} disabled={busy}>{busy ? '定位中…' : '使用目前位置'}</button>}
        {onPickOnMap && <button className="btn sm" type="button" onClick={onPickOnMap}>在地圖上點選</button>}
        {value && <button className="btn sm" type="button" onClick={() => setEditing(false)}>取消</button>}
      </div>
      {err && <p className="err">{err}</p>}
      {shown.length > 0 && (
        <div className="results" role="listbox" aria-label={`${label}選項`}>
          {shown.map((p, i) => (
            <button key={`${p.lat},${p.lng},${i}`} type="button" onClick={() => { onChange({ lat: p.lat, lng: p.lng, address: (p as any).name && !q ? `${(p as any).name}` : p.address }); setQ(''); setOpen(false); }}>
              <div style={{ fontWeight: 500 }}>{(p as any).name && !q ? (p as any).name : p.address}</div>
              {(p as any).name && !q && p.address && <div className="fine">{p.address}</div>}
            </button>
          ))}
        </div>
      )}
      {q.trim() && results.length === 0 && <p className="fine">找不到符合的地點，可以改用「在地圖上點選」。</p>}
    </div>
  );
}
