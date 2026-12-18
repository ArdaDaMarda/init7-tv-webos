// Text for Stream info's measured values: what the relay read from the stream itself (video sequence
// header / SPS, audio frame headers), as opposed to the PMT. Technical names, as the stream carries them.

const LAYOUT_WORDS = { '1.0': 'mono', '2.0': 'stereo' };

// "AC-3 stereo · 48 kHz · 384 kbit/s". "5.1", "dual mono" (1+1) and "joint stereo" (MP2) stay as they are.
export function frameText(f) {
  if (!f) return '';
  const layout = f.layout ? LAYOUT_WORDS[f.layout] || f.layout : '';
  return [
    [f.format, layout].filter(Boolean).join(' '),
    f.hz ? `${f.hz / 1000} kHz` : '',
    f.kbps ? `${f.kbps} kbit/s` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

// "5.9 Mbit/s": the measured video bitrate; empty without one.
export function rateText(kbps) {
  return typeof kbps === 'number' ? `${(kbps / 1000).toFixed(1)} Mbit/s` : '';
}

// "1920×1080i50", "1280×720p50", "960×1080i50", "1920×1080p" (no frame rate sent): the coded size as the stream
// sends it, the scan and the rate as broadcast names it (fields per second for interlaced, frames for
// progressive). Without a signalled scan only the size; empty without a size.
export function videoText(v) {
  if (!v || !v.width || !v.height) return '';
  const size = `${v.width}×${v.height}`;
  if (!v.scan) return size;
  const interlaced = v.scan === 'interlaced';
  const rate = v.fps ? Math.round(v.fps * (interlaced ? 2 : 1) * 100) / 100 : '';
  return `${size}${interlaced ? 'i' : 'p'}${rate}`;
}
