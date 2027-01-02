export const IMAGE_MIN_ZOOM = 1;
export const IMAGE_MAX_ZOOM = 5;

export function fitScale(naturalWidth, naturalHeight, stageWidth, stageHeight) {
  const nw = Number(naturalWidth) || 0;
  const nh = Number(naturalHeight) || 0;
  const sw = Number(stageWidth) || 0;
  const sh = Number(stageHeight) || 0;
  if (nw <= 0 || nh <= 0 || sw <= 0 || sh <= 0) return 1;
  return Math.min(sw / nw, sh / nh, 1);
}

export function clampZoom(value, min = IMAGE_MIN_ZOOM, max = IMAGE_MAX_ZOOM) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

export function zoomAfterWheel(current, deltaY, min = IMAGE_MIN_ZOOM, max = IMAGE_MAX_ZOOM) {
  if (!Number.isFinite(Number(deltaY)) || Number(deltaY) === 0) return clampZoom(current, min, max);
  const factor = Number(deltaY) < 0 ? 1.15 : 1 / 1.15;
  return clampZoom(Number(current) * factor, min, max);
}

export function clampPan(x, y, offsetX, offsetY, limitX, limitY) {
  const lx = Math.max(0, Number(limitX) || 0);
  const ly = Math.max(0, Number(limitY) || 0);
  return {
    x: Math.max(-lx, Math.min(lx, (Number(offsetX) || 0) - (Number(x) || 0))),
    y: Math.max(-ly, Math.min(ly, (Number(offsetY) || 0) - (Number(y) || 0))),
  };
}

export function panLimits(imageWidth, imageHeight, stageWidth, stageHeight) {
  return {
    x: Math.max(0, (imageWidth - stageWidth) / 2),
    y: Math.max(0, (imageHeight - stageHeight) / 2),
  };
}
