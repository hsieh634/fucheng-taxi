export interface LatLng { lat: number; lng: number }
export interface Place extends LatLng { address: string; name?: string }

export interface DriverPublic {
  id: number;
  name: string;
  phone: string | null;
  plate: string;
  carModel: string;
  carColor: string;
  rating: number | null;
  lat: number | null;
  lng: number | null;
}

export type OrderStatus = 'dispatching' | 'accepted' | 'arrived' | 'on_trip' | 'completed' | 'cancelled' | 'no_driver';

export interface Order {
  id: number;
  status: OrderStatus;
  dispatchMode: 'broadcast' | 'nearest';
  dispatchDeadline: string;
  passengerId: number | null;
  passengerName: string;
  passengerPhone: string;
  driverId: number | null;
  pickup: Place;
  dropoff: Place | null;
  note: string;
  estDistanceM: number | null;
  estDurationS: number | null;
  estFare: number | null;
  finalFare: number | null;
  paymentMethod: string;
  commissionPoints: number | null;
  rating: number | null;
  cancelReason: string | null;
  cancelledBy: string | null;
  createdAt: string;
  acceptedAt: string | null;
  arrivedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  driver: DriverPublic | null;
  driverName?: string | null;
  plate?: string | null;
}

export interface Offer {
  orderId: number;
  mode: 'broadcast' | 'nearest';
  pickup: Place;
  dropoff: Place | null;
  note: string;
  distanceToPickupM: number;
  estDistanceM: number | null;
  estFare: number | null;
  paymentMethod: string;
  expiresAt: string;
}

export const STATUS: Record<OrderStatus, { text: string; tone: 'warn' | 'info' | 'accent' | 'go' | 'muted' }> = {
  dispatching: { text: '派單中', tone: 'warn' },
  accepted: { text: '前往上車點', tone: 'info' },
  arrived: { text: '司機已抵達', tone: 'info' },
  on_trip: { text: '行程中', tone: 'accent' },
  completed: { text: '已完成', tone: 'go' },
  cancelled: { text: '已取消', tone: 'muted' },
  no_driver: { text: '無人接單', tone: 'warn' },
};

export const PAYMENT: Record<string, string> = { cash: '現金', card: '信用卡', line_pay: 'LINE Pay', jko: '街口支付' };

export const money = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('zh-TW'));
export const km = (m: number | null | undefined) => (m == null ? '—' : `${(m / 1000).toFixed(1)} 公里`);
export const minutes = (s: number | null | undefined) => (s == null ? '—' : `${Math.max(1, Math.round(s / 60))} 分鐘`);

export function hm(iso: string | null | undefined) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Taipei' });
}
export function dateTime(iso: string | null | undefined) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Taipei' });
}

export function haversineM(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** 市區平均時速 25 公里、道路距離約直線 1.35 倍的粗估 */
export function etaSeconds(from: LatLng, to: LatLng) {
  return (haversineM(from, to) * 1.35) / (25000 / 3600);
}

export function navUrl(p: LatLng) {
  return `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=driving`;
}

export function todayTaipei() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
