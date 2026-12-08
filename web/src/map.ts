// 地図 (Leaflet + OpenStreetMap) の共通の設定。タイルの URL を変えたら infra/lib/mappy-stack.ts の TILE_ORIGIN (CSP) も変える
export const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';
