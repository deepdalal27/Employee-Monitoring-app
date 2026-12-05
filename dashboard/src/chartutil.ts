export { clock, dur, hourLabel } from './format';

export function hhmmToMin(s: string) {
  const [h, m] = (s || '0:0').split(':').map(Number);
  return h * 60 + (m || 0);
}
