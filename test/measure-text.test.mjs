// Stream info's text for values measured from the stream itself.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameText, rateText, videoText } from '../src/app/js/measure-text.js';

test('frameText names a measured frame header with technical names, as the frames carry them', () => {
  assert.equal(frameText({ format: 'AC-3', layout: '2.0', kbps: 384, hz: 48000 }), 'AC-3 stereo · 48 kHz · 384 kbit/s');
  assert.equal(frameText({ format: 'AC-3', layout: '1.0', kbps: 96, hz: 48000 }), 'AC-3 mono · 48 kHz · 96 kbit/s');
  assert.equal(
    frameText({ format: 'E-AC-3', layout: '5.1', kbps: 384, hz: 48000 }),
    'E-AC-3 5.1 · 48 kHz · 384 kbit/s',
  );
  assert.equal(
    frameText({ format: 'MP2', layout: 'joint stereo', kbps: 192, hz: 44100 }),
    'MP2 joint stereo · 44.1 kHz · 192 kbit/s',
  );
  assert.equal(frameText({ format: 'AAC (LATM)', layout: null, kbps: null, hz: null }), 'AAC (LATM)');
  assert.equal(frameText(null), '');
});

test('rateText shows the measured video bitrate in Mbit/s with one decimal', () => {
  assert.equal(rateText(5875), '5.9 Mbit/s');
  assert.equal(rateText(25630), '25.6 Mbit/s');
  assert.equal(rateText(0), '0.0 Mbit/s');
  assert.equal(rateText(null), '');
});

test('videoText gives the full coded size with scan and rate: fields for interlaced, frames for progressive', () => {
  const v = (width, height, scan, fps) => ({ codec: 'H.264', width, height, scan, fps });
  assert.equal(videoText(v(1920, 1080, 'interlaced', 25)), '1920×1080i50');
  assert.equal(videoText(v(1280, 720, 'progressive', 50)), '1280×720p50');
  assert.equal(videoText(v(960, 1080, 'interlaced', 25)), '960×1080i50');
  assert.equal(videoText(v(720, 576, 'interlaced', 25)), '720×576i50');
  assert.equal(videoText(v(1920, 1080, 'progressive', 50)), '1920×1080p50');
  assert.equal(videoText(v(1920, 1080, 'interlaced', 29.97)), '1920×1080i59.94');
  assert.equal(videoText(v(1920, 1080, 'progressive', 23.976)), '1920×1080p23.98');
  assert.equal(videoText(v(1280, 720, 'progressive', null)), '1280×720p'); // no frame rate sent
  assert.equal(videoText(v(1920, 1080, null, 50)), '1920×1080'); // scan not signalled
  assert.equal(videoText(null), '');
});
