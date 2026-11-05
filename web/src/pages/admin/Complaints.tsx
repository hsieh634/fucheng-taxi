import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { dateTime } from '../../lib/format';

export function Complaints({ toast, onChanged }: { toast: (t: string) => void; onChanged: () => void }) {
  const [status, setStatus] = useState<'open' | 'closed'>('open');
  const [list, setList] = useState<any[] | null>(null);
  const [answer, setAnswer] = useState<Record<number, string>>({});
  const [newOrder, setNewOrder] = useState('');
  const [newContact, setNewContact] = useState('');
  const [newContent, setNewContent] = useState('');

  const load = useCallback(async () => {
    try {
      setList((await api<{ complaints: any[] }>('admin', 'GET', `/api/admin/complaints?status=${status}`)).complaints);
    } catch (x: any) {
      toast(x.message);
    }
  }, [status, toast]);
  useEffect(() => {
    load();
  }, [load]);

  async function close(id: number) {
    try {
      await api('admin', 'POST', `/api/admin/complaints/${id}/close`, { resolution: answer[id] ?? '' });
      toast(`申訴 #${id} 已結案`);
      load();
      onChanged();
    } catch (x: any) {
      toast(x.message);
    }
  }

  return (
    <>
      <h1 style={{ fontSize: 20 }}>申訴與意見</h1>
      <p className="fine">法規要求申訴案件編號並記錄處理結果。電話打進來的申訴也請在這裡登記。</p>
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('admin', 'POST', '/api/admin/complaints', { orderId: newOrder ? Number(newOrder) : null, contact: newContact, content: newContent });
            setNewOrder(''); setNewContact(''); setNewContent('');
            toast('已登記');
            load();
          } catch (x: any) {
            toast(x.message);
          }
        }}
      >
        <h2>登記電話申訴</h2>
        <div className="form-grid">
          <label className="field" htmlFor="cp-order"><span>訂單編號（選填）</span><input id="cp-order" inputMode="numeric" value={newOrder} onChange={(e) => setNewOrder(e.target.value.replace(/\D/g, ''))} /></label>
          <label className="field" htmlFor="cp-contact"><span>聯絡方式</span><input id="cp-contact" value={newContact} onChange={(e) => setNewContact(e.target.value)} /></label>
        </div>
        <label className="field" htmlFor="cp-content"><span>內容</span><textarea id="cp-content" value={newContent} onChange={(e) => setNewContent(e.target.value)} required /></label>
        <button className="btn sm primary" style={{ alignSelf: 'flex-start' }} disabled={newContent.trim().length < 2}>登記</button>
      </form>
      <div className="card">
        <div className="seg" role="group" aria-label="篩選">
          <button aria-pressed={status === 'open'} onClick={() => setStatus('open')}>處理中</button>
          <button aria-pressed={status === 'closed'} onClick={() => setStatus('closed')}>已結案</button>
        </div>
        {!list ? <div className="spinner" /> : list.length === 0 ? <p className="fine">沒有案件。</p> : (
          <div className="list">
            {list.map((c) => (
              <div key={c.id} className="stack sm">
                <div className="row between wrap">
                  <b>#{c.id}{c.orderId && ` · 訂單 #${c.orderId}`}</b>
                  <span className="fine">{dateTime(c.createdAt)} · {c.reporterName || c.contact || '電話登記'}{c.reporterRole === 'driver' && '（司機）'}</span>
                </div>
                <div style={{ whiteSpace: 'pre-wrap' }}>{c.content}</div>
                {c.status === 'open' ? (
                  <div className="row wrap">
                    <input aria-label={`申訴 ${c.id} 處理結果`} placeholder="處理結果" value={answer[c.id] ?? ''} onChange={(e) => setAnswer({ ...answer, [c.id]: e.target.value })} style={{ flex: 1, minWidth: 200 }} />
                    <button className="btn sm" disabled={!answer[c.id]?.trim()} onClick={() => close(c.id)}>結案</button>
                  </div>
                ) : (
                  <p className="fine">處理結果：{c.resolution}（{c.handlerName}，{dateTime(c.closedAt)}）</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
