import { useState, type FormEvent } from 'react';
import { api, setToken } from '../lib/api';

interface Props {
  as: 'passenger' | 'driver';
  title: string;
  subtitle: string;
  onDone: () => void;
}

export function PhoneLogin({ as, title, subtitle, onDone }: Props) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function send(e?: FormEvent) {
    e?.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const r = await api<{ devCode?: string }>(null, 'POST', '/api/auth/otp', { phone });
      setDevCode(r.devCode ?? null);
      setSent(true);
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const r = await api<{ token: string }>(null, 'POST', '/api/auth/verify', { phone, code, as });
      setToken(as, r.token);
      onDone();
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-page">
      <div className="login-card">
        <div className="brand" style={{ fontSize: 26 }}>府城派車</div>
        <div>
          <h1 style={{ fontSize: 20 }}>{title}</h1>
          <p className="fine">{subtitle}</p>
        </div>
        {!sent ? (
          <form className="stack" onSubmit={send}>
            <label className="field" htmlFor="login-phone">
              <span>手機號碼</span>
              <input id="login-phone" inputMode="tel" autoComplete="tel" placeholder="0912345678" value={phone} onChange={(e) => setPhone(e.target.value)} required />
            </label>
            {err && <p className="err">{err}</p>}
            <button className="btn primary block lg" disabled={busy || phone.length < 10}>{busy ? '傳送中…' : '傳送驗證碼'}</button>
          </form>
        ) : (
          <form className="stack" onSubmit={verify}>
            <p className="fine">驗證碼已傳到 {phone}</p>
            {devCode && <p className="banner" style={{ borderRadius: 8 }}>測試模式（尚未接簡訊服務）：驗證碼是 <b className="mono">{devCode}</b></p>}
            <label className="field" htmlFor="login-code">
              <span>6 位數驗證碼</span>
              <input id="login-code" className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
            </label>
            {err && <p className="err">{err}</p>}
            <button className="btn primary block lg" disabled={busy || code.length !== 6}>{busy ? '驗證中…' : '登入'}</button>
            <div className="row between">
              <button type="button" className="btn sm" onClick={() => { setSent(false); setCode(''); }}>換號碼</button>
              <button type="button" className="btn sm" onClick={() => send()} disabled={busy}>重新傳送</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
