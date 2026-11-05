import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

interface Settings {
  dispatchMode: 'broadcast' | 'nearest';
  radiusM: number;
  maxWaitS: number;
  offerTimeoutS: number;
  locationFreshS: number;
  commissionPercent: number;
  minPoints: number;
  fare: { baseFare: number; baseDistanceM: number; stepDistanceM: number; stepFare: number; nightSurcharge: number };
  serviceArea: { name: string; lat: number; lng: number; zoom: number };
  supportPhone: string;
}

export function SettingsPage({ toast }: { toast: (t: string) => void }) {
  const [s, setS] = useState<Settings | null>(null);
  const [places, setPlaces] = useState<any[]>([]);
  const [np, setNp] = useState({ name: '', address: '', lat: '', lng: '' });

  const loadPlaces = () => api<{ places: any[] }>('admin', 'GET', '/api/admin/places').then((r) => setPlaces(r.places));
  useEffect(() => {
    api<{ settings: Settings }>('admin', 'GET', '/api/admin/settings').then((r) => setS(r.settings)).catch((x) => toast(x.message));
    loadPlaces().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!s) return <div className="spinner" />;
  const num = (v: string) => (v === '' ? 0 : Number(v));

  async function save() {
    try {
      const r = await api<{ settings: Settings }>('admin', 'PUT', '/api/admin/settings', s);
      setS(r.settings);
      toast('設定已儲存，新訂單開始套用');
    } catch (x: any) {
      toast(x.message);
    }
  }

  return (
    <>
      <h1 style={{ fontSize: 20 }}>設定</h1>
      <div className="card">
        <h2>派單</h2>
        <div className="seg" role="group" aria-label="派單模式">
          <button aria-pressed={s.dispatchMode === 'broadcast'} onClick={() => setS({ ...s, dispatchMode: 'broadcast' })}>搶單制</button>
          <button aria-pressed={s.dispatchMode === 'nearest'} onClick={() => setS({ ...s, dispatchMode: 'nearest' })}>自動派最近空車</button>
        </div>
        <p className="fine">{s.dispatchMode === 'broadcast' ? '訂單推播給範圍內所有空車，先按先得。' : '訂單只派給最近的空車，司機沒回應就換下一位。'}</p>
        <div className="form-grid">
          <label className="field" htmlFor="st-radius"><span>派單範圍（公尺）</span><input id="st-radius" type="number" value={s.radiusM} onChange={(e) => setS({ ...s, radiusM: num(e.target.value) })} /></label>
          <label className="field" htmlFor="st-wait"><span>最長找車時間（秒）</span><input id="st-wait" type="number" value={s.maxWaitS} onChange={(e) => setS({ ...s, maxWaitS: num(e.target.value) })} /></label>
          <label className="field" htmlFor="st-timeout"><span>自動派單時司機回應時間（秒）</span><input id="st-timeout" type="number" value={s.offerTimeoutS} onChange={(e) => setS({ ...s, offerTimeoutS: num(e.target.value) })} /></label>
          <label className="field" htmlFor="st-fresh"><span>定位超過幾秒未更新就不派單</span><input id="st-fresh" type="number" value={s.locationFreshS} onChange={(e) => setS({ ...s, locationFreshS: num(e.target.value) })} /></label>
        </div>
      </div>
      <div className="card">
        <h2>抽成與點數</h2>
        <div className="form-grid">
          <label className="field" htmlFor="st-comm"><span>每單抽成（%）</span><input id="st-comm" type="number" step="0.5" value={s.commissionPercent} onChange={(e) => setS({ ...s, commissionPercent: num(e.target.value) })} /></label>
          <label className="field" htmlFor="st-min"><span>點數低於多少就不派單</span><input id="st-min" type="number" value={s.minPoints} onChange={(e) => setS({ ...s, minPoints: num(e.target.value) })} /></label>
        </div>
      </div>
      <div className="card">
        <h2>車資試算費率</h2>
        <p className="fine">只用來給乘客預估車資，實際車資以跳表為準。請改成當地公告費率。</p>
        <div className="form-grid">
          <label className="field" htmlFor="st-base"><span>起跳價（元）</span><input id="st-base" type="number" value={s.fare.baseFare} onChange={(e) => setS({ ...s, fare: { ...s.fare, baseFare: num(e.target.value) } })} /></label>
          <label className="field" htmlFor="st-based"><span>起跳距離（公尺）</span><input id="st-based" type="number" value={s.fare.baseDistanceM} onChange={(e) => setS({ ...s, fare: { ...s.fare, baseDistanceM: num(e.target.value) } })} /></label>
          <label className="field" htmlFor="st-step"><span>每跳距離（公尺）</span><input id="st-step" type="number" value={s.fare.stepDistanceM} onChange={(e) => setS({ ...s, fare: { ...s.fare, stepDistanceM: num(e.target.value) } })} /></label>
          <label className="field" htmlFor="st-stepf"><span>每跳金額（元）</span><input id="st-stepf" type="number" value={s.fare.stepFare} onChange={(e) => setS({ ...s, fare: { ...s.fare, stepFare: num(e.target.value) } })} /></label>
          <label className="field" htmlFor="st-night"><span>夜間加成（元，23–6 點）</span><input id="st-night" type="number" value={s.fare.nightSurcharge} onChange={(e) => setS({ ...s, fare: { ...s.fare, nightSurcharge: num(e.target.value) } })} /></label>
        </div>
      </div>
      <div className="card">
        <h2>其他</h2>
        <div className="form-grid">
          <label className="field" htmlFor="st-phone"><span>客服電話</span><input id="st-phone" value={s.supportPhone} onChange={(e) => setS({ ...s, supportPhone: e.target.value })} /></label>
          <label className="field" htmlFor="st-area"><span>服務區域名稱</span><input id="st-area" value={s.serviceArea.name} onChange={(e) => setS({ ...s, serviceArea: { ...s.serviceArea, name: e.target.value } })} /></label>
          <label className="field" htmlFor="st-lat"><span>地圖中心緯度</span><input id="st-lat" type="number" step="0.0001" value={s.serviceArea.lat} onChange={(e) => setS({ ...s, serviceArea: { ...s.serviceArea, lat: num(e.target.value) } })} /></label>
          <label className="field" htmlFor="st-lng"><span>地圖中心經度</span><input id="st-lng" type="number" step="0.0001" value={s.serviceArea.lng} onChange={(e) => setS({ ...s, serviceArea: { ...s.serviceArea, lng: num(e.target.value) } })} /></label>
        </div>
      </div>
      <button className="btn primary" style={{ alignSelf: 'flex-start' }} onClick={save}>儲存設定</button>

      <div className="card">
        <h2>常用地點</h2>
        <p className="fine">乘客和客服選地點時會優先顯示。座標可以在 Google 地圖上按右鍵複製。</p>
        <table>
          <thead><tr><th>名稱</th><th>地址</th><th>座標</th><th /></tr></thead>
          <tbody>
            {places.map((p) => (
              <tr key={p.id}><td>{p.name}</td><td>{p.address}</td><td className="mono fine">{p.lat.toFixed(5)}, {p.lng.toFixed(5)}</td>
                <td><button className="btn sm danger" onClick={() => api('admin', 'DELETE', `/api/admin/places/${p.id}`).then(loadPlaces).catch((x) => toast(x.message))}>刪除</button></td></tr>
            ))}
          </tbody>
        </table>
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api('admin', 'POST', '/api/admin/places', { name: np.name, address: np.address, lat: Number(np.lat), lng: Number(np.lng), sort: places.length + 1 });
              setNp({ name: '', address: '', lat: '', lng: '' });
              loadPlaces();
            } catch (x: any) {
              toast(x.message);
            }
          }}
        >
          <label className="field" htmlFor="np-name"><span>名稱</span><input id="np-name" value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} required /></label>
          <label className="field" htmlFor="np-addr"><span>地址</span><input id="np-addr" value={np.address} onChange={(e) => setNp({ ...np, address: e.target.value })} /></label>
          <label className="field" htmlFor="np-lat"><span>緯度</span><input id="np-lat" value={np.lat} onChange={(e) => setNp({ ...np, lat: e.target.value })} required /></label>
          <label className="field" htmlFor="np-lng"><span>經度</span><input id="np-lng" value={np.lng} onChange={(e) => setNp({ ...np, lng: e.target.value })} required /></label>
          <button className="btn sm" style={{ alignSelf: 'end' }}>新增地點</button>
        </form>
      </div>
    </>
  );
}
