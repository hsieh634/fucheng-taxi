import { config } from './config.js';

export interface LatLng { lat: number; lng: number }

/** 兩點直線距離（公尺） */
export function haversineM(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export interface RouteEstimate { distanceM: number; durationS: number; source: 'google' | 'estimate' }

/** 沒有 Google 金鑰時的估算：道路距離約為直線的 1.35 倍，市區平均時速 25 公里 */
export function roughRoute(a: LatLng, b: LatLng): RouteEstimate {
  const distanceM = Math.round(haversineM(a, b) * 1.35);
  return { distanceM, durationS: Math.round(distanceM / (25000 / 3600)), source: 'estimate' };
}

export async function estimateRoute(a: LatLng, b: LatLng): Promise<RouteEstimate> {
  if (!config.googleMapsKey) return roughRoute(a, b);
  try {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': config.googleMapsKey,
        'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration',
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: a.lat, longitude: a.lng } } },
        destination: { location: { latLng: { latitude: b.lat, longitude: b.lng } } },
        travelMode: 'DRIVE',
        routingPreference: 'TRAFFIC_AWARE',
        languageCode: 'zh-TW',
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(`Routes API ${res.status}`);
    const data: any = await res.json();
    const route = data.routes?.[0];
    if (!route) throw new Error('沒有路線');
    return { distanceM: route.distanceMeters, durationS: parseInt(String(route.duration), 10), source: 'google' };
  } catch {
    return roughRoute(a, b);
  }
}

export interface GeoResult { name: string; address: string; lat: number; lng: number }

export async function searchAddress(query: string, near: LatLng): Promise<GeoResult[]> {
  if (!config.googleMapsKey) return [];
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': config.googleMapsKey,
      'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.location',
    },
    body: JSON.stringify({
      textQuery: query,
      languageCode: 'zh-TW',
      regionCode: 'TW',
      locationBias: { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 30000 } },
      pageSize: 8,
    }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) return [];
  const data: any = await res.json();
  return (data.places ?? []).map((p: any) => ({
    name: p.displayName?.text ?? '',
    address: p.formattedAddress ?? '',
    lat: p.location.latitude,
    lng: p.location.longitude,
  }));
}

export async function reverseGeocode(p: LatLng): Promise<string | null> {
  if (!config.googleMapsKey) return null;
  const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${p.lat},${p.lng}&language=zh-TW&key=${config.googleMapsKey}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) return null;
  const data: any = await res.json();
  return data.results?.[0]?.formatted_address ?? null;
}
