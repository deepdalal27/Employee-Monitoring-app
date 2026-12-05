'use strict';
/**
 * Captures every connected display with Electron's desktopCapturer.
 * Full image: longest side <= 1920 px, JPEG q70 (~150-300 KB). Thumbnail: 360 px.
 * Blur mode (admin setting) pixelates the image before it leaves the PC.
 */
const { desktopCapturer, screen } = require('electron');

const MAX_SIDE = 1920;

function fit(size, max) {
  const scale = Math.min(1, max / Math.max(size.width, size.height));
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) };
}

async function captureAllScreens({ blur = false } = {}) {
  const displays = screen.getAllDisplays();
  // Ask for thumbnails as large as the biggest display so nothing is upscaled.
  const big = displays.reduce(
    (a, d) => ({
      width: Math.max(a.width, Math.round(d.size.width * d.scaleFactor)),
      height: Math.max(a.height, Math.round(d.size.height * d.scaleFactor)),
    }),
    { width: 1, height: 1 },
  );
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: fit(big, 3840) });
  const order = new Map(displays.map((d, i) => [String(d.id), i]));
  const shots = [];
  for (const [i, src] of sources.entries()) {
    let img = src.thumbnail;
    if (!img || img.isEmpty()) continue;
    const size = fit(img.getSize(), MAX_SIDE);
    img = img.resize({ ...size, quality: 'good' });
    if (blur) {
      const tiny = img.resize({ width: Math.max(8, Math.round(size.width / 40)), quality: 'good' });
      img = tiny.resize({ ...size, quality: 'good' });
    }
    const thumb = img.resize({ width: 360, quality: 'good' });
    shots.push({
      screen: order.get(String(src.display_id)) ?? i,
      width: size.width,
      height: size.height,
      image: img.toJPEG(70),
      thumb: thumb.toJPEG(60),
    });
  }
  shots.sort((a, b) => a.screen - b.screen);
  return shots;
}

module.exports = { captureAllScreens };
