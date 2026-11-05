import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import './styles.css';

const Ride = lazy(() => import('./pages/Ride'));
const Driver = lazy(() => import('./pages/Driver'));
const Admin = lazy(() => import('./pages/admin/Admin'));

function Home() {
  return (
    <div className="home">
      <div className="brand" style={{ fontSize: 32 }}>府城派車</div>
      <p className="muted">台南在地計程車叫車服務。</p>
      <div className="home-links">
        <Link to="/ride"><b>我要叫車</b><span className="fine">乘客用，手機打開就能叫車</span></Link>
        <Link to="/driver"><b>司機接單</b><span className="fine">司機用，可加到手機主畫面</span></Link>
        <Link to="/admin"><b>營運後台</b><span className="fine">客服與調度人員</span></Link>
      </div>
    </div>
  );
}

const loading = <div className="center-page"><div className="spinner" aria-label="載入中" /></div>;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={loading}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/ride" element={<Ride />} />
          <Route path="/driver" element={<Driver />} />
          <Route path="/admin/*" element={<Admin />} />
          <Route path="*" element={<Home />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
);
