import type { Settings } from './settings.js';

/** 台灣時間是否為夜間（23:00–06:00） */
export function isNight(at: Date): boolean {
  const h = (at.getUTCHours() + 8) % 24;
  return h >= 23 || h < 6;
}

/** 依跳表規則估算車資：起程 baseDistanceM 內 baseFare，之後每 stepDistanceM 加 stepFare */
export function estimateFare(distanceM: number, fare: Settings['fare'], at: Date = new Date()): number {
  let total = fare.baseFare;
  if (distanceM > fare.baseDistanceM) {
    total += Math.ceil((distanceM - fare.baseDistanceM) / fare.stepDistanceM) * fare.stepFare;
  }
  if (isNight(at)) total += fare.nightSurcharge;
  return total;
}

/** 平台抽成點數（無條件進位到整數） */
export function commissionFor(fare: number, percent: number): number {
  return Math.ceil((fare * percent) / 100);
}
