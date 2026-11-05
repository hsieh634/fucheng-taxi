import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { LatLng } from '../lib/format';

export interface MapMarker extends LatLng {
  id: string;
  kind: 'pickup' | 'dropoff' | 'car' | 'carBusy' | 'carTrip' | 'carOff' | 'me';
  label?: string;
  title?: string;
}

const TILE_URL = import.meta.env.VITE_TILE_URL || 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTR = import.meta.env.VITE_TILE_ATTRIBUTION || '&copy; OpenStreetMap 貢獻者';

function icon(m: MapMarker) {
  const cls: Record<MapMarker['kind'], string> = {
    pickup: 'mk pickup',
    dropoff: 'mk dropoff',
    car: 'mk car',
    carBusy: 'mk car busy',
    carTrip: 'mk car trip',
    carOff: 'mk car off',
    me: 'mk me',
  };
  const text = m.kind === 'pickup' ? '上' : m.kind === 'dropoff' ? '下' : '';
  const label = m.label ? `<div class="mk-label" style="position:absolute;top:100%;left:50%;transform:translate(-50%,3px)">${escapeHtml(m.label)}</div>` : '';
  const size = m.kind === 'pickup' ? 24 : m.kind === 'dropoff' ? 22 : 18;
  return L.divIcon({
    className: '',
    html: `<div style="position:relative"><div class="${cls[m.kind]}">${text}</div>${label}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

interface Props {
  center: LatLng;
  zoom?: number;
  markers: MapMarker[];
  /** 這個值改變時，地圖自動縮放到包含所有標記 */
  fitKey?: string;
  onMapClick?: (p: LatLng) => void;
  className?: string;
}

export function MapView({ center, zoom = 15, markers, fitKey, onMapClick, className }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<Map<string, L.Marker>>(new Map());
  const clickRef = useRef(onMapClick);
  clickRef.current = onMapClick;

  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true }).setView([center.lat, center.lng], zoom);
    L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTR }).addTo(m);
    L.control.zoom({ position: 'bottomright' }).addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => clickRef.current?.({ lat: e.latlng.lat, lng: e.latlng.lng }));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
      layer.current.clear();
    };
    // 只在第一次建立地圖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const seen = new Set<string>();
    for (const mk of markers) {
      seen.add(mk.id);
      const key = `${mk.kind}|${mk.label ?? ''}`;
      const existing = layer.current.get(mk.id);
      if (existing && (existing as any)._key === key) {
        existing.setLatLng([mk.lat, mk.lng]);
      } else {
        existing?.remove();
        const marker = L.marker([mk.lat, mk.lng], { icon: icon(mk), title: mk.title ?? mk.label ?? '', keyboard: false }).addTo(m);
        (marker as any)._key = key;
        layer.current.set(mk.id, marker);
      }
    }
    for (const [id, marker] of layer.current) {
      if (!seen.has(id)) {
        marker.remove();
        layer.current.delete(id);
      }
    }
  }, [markers]);

  useEffect(() => {
    const m = map.current;
    if (!m || fitKey === undefined) return;
    const pts = markers.map((x) => L.latLng(x.lat, x.lng));
    if (pts.length === 1) m.setView(pts[0], Math.max(m.getZoom(), 15));
    else if (pts.length > 1) m.fitBounds(L.latLngBounds(pts), { padding: [48, 48], maxZoom: 16 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  return <div ref={el} className={className} style={{ width: '100%', height: '100%' }} />;
}
