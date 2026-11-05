import { one, type Db } from './db.js';

export interface OrderRow {
  id: number;
  passenger_id: number | null;
  passenger_name: string;
  passenger_phone: string;
  driver_id: number | null;
  created_by_admin: number | null;
  status: OrderStatus;
  dispatch_mode: 'broadcast' | 'nearest';
  dispatch_deadline: Date;
  pickup_lat: number;
  pickup_lng: number;
  pickup_address: string;
  dropoff_lat: number | null;
  dropoff_lng: number | null;
  dropoff_address: string;
  note: string;
  est_distance_m: number | null;
  est_duration_s: number | null;
  est_fare: number | null;
  final_fare: number | null;
  payment_method: string;
  commission_points: number | null;
  rating: number | null;
  rating_comment: string | null;
  cancel_reason: string | null;
  cancelled_by: string | null;
  created_at: Date;
  accepted_at: Date | null;
  arrived_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  cancelled_at: Date | null;
}

export type OrderStatus = 'dispatching' | 'accepted' | 'arrived' | 'on_trip' | 'completed' | 'cancelled' | 'no_driver';
export const ACTIVE_STATUSES: OrderStatus[] = ['dispatching', 'accepted', 'arrived', 'on_trip'];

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

export function orderView(o: OrderRow, driver?: DriverPublic | null) {
  return {
    id: o.id,
    status: o.status,
    dispatchMode: o.dispatch_mode,
    dispatchDeadline: o.dispatch_deadline,
    passengerId: o.passenger_id,
    passengerName: o.passenger_name,
    passengerPhone: o.passenger_phone,
    driverId: o.driver_id,
    pickup: { lat: o.pickup_lat, lng: o.pickup_lng, address: o.pickup_address },
    dropoff: o.dropoff_lat != null && o.dropoff_lng != null ? { lat: o.dropoff_lat, lng: o.dropoff_lng, address: o.dropoff_address } : null,
    note: o.note,
    estDistanceM: o.est_distance_m,
    estDurationS: o.est_duration_s,
    estFare: o.est_fare,
    finalFare: o.final_fare,
    paymentMethod: o.payment_method,
    commissionPoints: o.commission_points,
    rating: o.rating,
    ratingComment: o.rating_comment,
    cancelReason: o.cancel_reason,
    cancelledBy: o.cancelled_by,
    createdAt: o.created_at,
    acceptedAt: o.accepted_at,
    arrivedAt: o.arrived_at,
    startedAt: o.started_at,
    completedAt: o.completed_at,
    cancelledAt: o.cancelled_at,
    driver: driver ?? null,
  };
}
export type OrderView = ReturnType<typeof orderView>;

export async function driverPublic(db: Db, driverId: number | null): Promise<DriverPublic | null> {
  if (!driverId) return null;
  const d = await one(
    db,
    `SELECT u.id, u.name, u.phone, d.plate, d.car_model, d.car_color, d.rating_sum, d.rating_count, d.lat, d.lng
     FROM users u JOIN drivers d ON d.user_id = u.id WHERE u.id = $1`,
    [driverId],
  );
  if (!d) return null;
  return {
    id: d.id,
    name: d.name,
    phone: d.phone,
    plate: d.plate,
    carModel: d.car_model,
    carColor: d.car_color,
    rating: d.rating_count ? Math.round((d.rating_sum / d.rating_count) * 10) / 10 : null,
    lat: d.lat,
    lng: d.lng,
  };
}

export async function loadOrderView(db: Db, orderId: number): Promise<OrderView | null> {
  const o = await one<OrderRow>(db, 'SELECT * FROM orders WHERE id = $1', [orderId]);
  if (!o) return null;
  return orderView(o, await driverPublic(db, o.driver_id));
}

/** 推播給司機的派單內容：上車前不給乘客電話 */
export function offerView(o: OrderRow, distanceM: number, expiresAt: Date) {
  return {
    orderId: o.id,
    mode: o.dispatch_mode,
    pickup: { lat: o.pickup_lat, lng: o.pickup_lng, address: o.pickup_address },
    dropoff: o.dropoff_lat != null && o.dropoff_lng != null ? { lat: o.dropoff_lat, lng: o.dropoff_lng, address: o.dropoff_address } : null,
    note: o.note,
    distanceToPickupM: distanceM,
    estDistanceM: o.est_distance_m,
    estFare: o.est_fare,
    paymentMethod: o.payment_method,
    expiresAt,
  };
}
export type OfferView = ReturnType<typeof offerView>;
