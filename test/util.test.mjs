import assert from 'node:assert/strict';
import { test } from 'node:test';
import { channelAbbr, day, esc, isSpecialLanguage, langName, logoHtml, progress } from '../src/app/js/util.js';

test('esc escapes HTML from API text', () => {
  assert.equal(esc('<b>"Tom" & \'Jerry\'</b>'), '&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;');
  assert.equal(esc(null), '');
});

test('day is an English weekday with the Swiss date order', () => {
  assert.equal(day(new Date(2026, 11, 22, 20, 15).getTime()), 'Tue 22.12.');
  assert.equal(day(new Date(2027, 0, 3).getTime()), 'Sun 03.01.');
});

test('progress is clamped to 0..100', () => {
  const p = { start: 1000, stop: 2000 };
  assert.equal(progress(p, 500), 0);
  assert.equal(progress(p, 1500), 50);
  assert.equal(progress(p, 9999), 100);
});

test('langName maps DVB codes', () => {
  assert.equal(langName('deu'), 'Deutsch');
  assert.equal(langName('NAR'), 'Audio description');
  assert.equal(langName('xyz'), 'XYZ'); // unknown codes are shown as the code
  assert.equal(langName(''), 'Unknown');
});

test('audio description / multilingual / special codes are special languages (wildcards when matching)', () => {
  assert.ok(!isSpecialLanguage('deu'));
  assert.ok(!isSpecialLanguage('en'));
  assert.ok(!isSpecialLanguage(''));
  for (const c of ['NAR', 'qad', 'qks', 'qtz', 'mis', 'mul', 'qaa', 'und', 'zxx']) {
    assert.ok(isSpecialLanguage(c), c);
  }
});

test('channelAbbr creates concise 2-4 char monograms for broken-logo fallback', () => {
  assert.equal(channelAbbr('SRF 1'), 'SRF1');
  assert.equal(channelAbbr('RSI LA 1'), 'RSI1');
  assert.equal(channelAbbr('Das Erste'), 'ERST');
  assert.equal(channelAbbr('3sat'), '3SAT');
  assert.equal(channelAbbr('arte D'), 'ARTE');
  assert.equal(channelAbbr('ZDFneo'), 'ZDFN');
  assert.equal(channelAbbr('TF1'), 'TF1');
  assert.equal(channelAbbr(''), 'TV');
});

test('logoHtml renders fallback class when logo URL is missing', () => {
  const noLogo = logoHtml({ name: 'SRF 1', logo: '' });
  assert.match(noLogo, /class="logo fallback"/);
  assert.match(noLogo, />SRF1</);
  assert.ok(!noLogo.includes('<img'));

  const withLogo = logoHtml({ name: 'SRF 1', logo: 'https://example/srf1.png' }, 'div');
  assert.match(withLogo, /^<div class="logo"><img src="https:\/\/example\/srf1\.png"/);
  assert.match(withLogo, />SRF1</);
});
