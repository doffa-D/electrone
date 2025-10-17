import { screen } from 'electron';

export function applyAdaptiveZoom(popupWindow) {
  if (!popupWindow || popupWindow.isDestroyed()) return;
  try {
    const popupBounds = popupWindow.getBounds();
    const display = screen.getDisplayNearestPoint({ x: popupBounds.x, y: popupBounds.y });

    // The display's scale factor is the most reliable way to determine pixel density.
    // 1.0 is a standard display (~96 DPI), 2.0 is a high-DPI/Retina display.
    // We calculate the zoom factor as the inverse of the scale factor to normalize UI size.
    const zoomFactor = 1 / display.scaleFactor;

    // We clamp the zoom factor to a reasonable range (e.g., 80% to 100%) to prevent
    // the UI from becoming too small on very high-DPI displays.
    const finalZoomFactor = Math.max(0.8, Math.min(1.0, zoomFactor));

    popupWindow.webContents.setZoomFactor(finalZoomFactor);
  } catch (error) {
    // If anything fails, fall back to a default zoom factor of 1.0.
    try { popupWindow.webContents.setZoomFactor(1.0); } catch {}
  }
}
