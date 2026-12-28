/* global atob, btoa, OfflineAudioContext -- some of it runs in the page */
// The FLAC and MP3 checks of the in-app run (mix/tools/app.mjs), on the Finish page: export
// each type, then decode the downloads in Chrome, with afconvert and with ffmpeg.
import { Buffer } from 'node:buffer';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { unzipSync } from 'fflate';
import { quantise } from '../encode.js';
import { readWav } from '../wav.js';

/** Whole numbers, interleaved, from a little-endian PCM buffer. */
const pcm = (bytes, width) =>
  Int32Array.from({ length: bytes.length / width }, (_, i) => bytes.readIntLE(i * width, width));
const interleave = (a, b) => {
  const out = new Int32Array(a.length * 2);
  for (let i = 0; i < a.length; i += 1) {
    out[2 * i] = a[i];
    out[2 * i + 1] = b[i];
  }
  return out;
};
const differing = (a, b) => {
  if (a.length !== b.length) return `${a.length} samples against ${b.length}`;
  let count = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) count += 1;
  return count;
};
const ffmpeg = (file, width) =>
  pcm(
    execFileSync(
      'ffmpeg',
      ['-v', 'error', '-i', file, '-f', `s${width * 8}le`, '-acodec', `pcm_s${width * 8}le`, '-'],
      { maxBuffer: 1 << 28 }
    ),
    width
  );
function afconvert(file, width) {
  const out = `${file}.${width}.wav`;
  execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI${width * 8}`, file, out]);
  const bytes = readFileSync(out);
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = bytes.readUInt32LE(at + 4);
    if (bytes.toString('latin1', at, at + 4) === 'data') {
      return pcm(bytes.subarray(at + 8, at + 8 + size), width);
    }
    at += 8 + size + (size % 2);
  }
  throw new Error('afconvert wrote no data.');
}
/** Loudness and true peak as ffmpeg's EBU R128 meter reads them. */
function meter(file) {
  const { stderr } = spawnSync(
    'ffmpeg',
    ['-nostats', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
    { encoding: 'utf8' }
  );
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
  return {
    lufs: Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1]),
    // A silent file reads -inf.
    peak: Number(/Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary)?.[1].replace('inf', 'Infinity')),
  };
}
/** Chrome's own decoder, at the file's rate: whole numbers of `bits`, interleaved. */
async function inChrome(page, bytes, rate, bits) {
  const base64 = await page.evaluate(
    async ({ data, rate, bits }) => {
      const file = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const player = new OfflineAudioContext(2, 1, rate);
      const sound = await player.decodeAudioData(file.buffer);
      const l = sound.getChannelData(0);
      const r = sound.getChannelData(1);
      const out = new Int32Array(l.length * 2);
      for (let i = 0; i < l.length; i += 1) {
        // Chrome scales 16-bit samples to -1..1 by one step less above zero than below.
        const whole = (v) => Math.round(v * (bits === 16 && v > 0 ? 32767 : 2 ** (bits - 1)));
        out[2 * i] = whole(l[i]);
        out[2 * i + 1] = whole(r[i]);
      }
      const view = new Uint8Array(out.buffer);
      let text = '';
      for (let at = 0; at < view.length; at += 32768) {
        text += String.fromCharCode(...view.subarray(at, at + 32768));
      }
      return btoa(text);
    },
    { data: bytes.toString('base64'), rate, bits }
  );
  const raw = Buffer.from(base64, 'base64');
  return new Int32Array(raw.buffer, raw.byteOffset, raw.length / 4);
}
/** Where `b` sits against `a`, in frames (positive: b is late), over the loudest half second. */
function lag(a, b) {
  let loudest = 0;
  for (let i = 0; i < a.length; i += 2) if (Math.abs(a[i]) > Math.abs(a[loudest])) loudest = i;
  const from = Math.max(2000, Math.min(loudest / 2 - 2000, a.length / 2 - 26000));
  let best = { shift: 0, sum: -Infinity };
  for (let shift = -1500; shift <= 1500; shift += 1) {
    let sum = 0;
    for (let i = from; i < from + 24000; i += 1) sum += a[2 * i] * (b[2 * (i + shift)] ?? 0);
    if (sum > best.sum) best = { shift, sum };
  }
  return best.shift;
}

export async function checkFormats({ page, button, check, say, shot }) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'sb-formats-'));
  const choice = (name) => page.getByRole('button', { name: new RegExp(`^${name}`) });
  const exportAs = async (type, more) => {
    const again = button('Export again');
    if (await again.count()) await again.click();
    await page.getByRole('tab', { name: type, exact: true }).click();
    if (more) {
      const toggle = button('More for File type');
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
      await choice(more.menu).click();
      await page.getByText(more.item, { exact: true }).last().click();
    }
    const download = page.waitForEvent('download', { timeout: 120000 });
    const began = Date.now();
    await button('Export').click();
    const got = await download.catch(async (error) => {
      await shot?.('finish-no-download');
      throw new Error(`${error.message}\nOn the page: ${await page.locator('body').innerText()}`);
    });
    const file = path.join(folder, `${results.length}-${got.suggestedFilename()}`);
    await got.saveAs(file);
    results.push(file);
    await button('Export again').waitFor();
    return {
      file,
      bytes: readFileSync(file),
      seconds: (Date.now() - began) / 1000,
      screen: (await page.locator('.sb-done-words').textContent()).trim(),
    };
  };
  const results = [];
  try {
    const wav24 = await exportAs('WAV', { menu: 'Bit depth', item: '24 bit' });
    const wav32 = await exportAs('WAV', { menu: 'Bit depth', item: '32 bit' });
    const float = readWav(new Uint8Array(wav32.bytes));
    const read24 = readWav(new Uint8Array(wav24.bytes));
    const rate = read24.rate;
    const exact = {
      24: interleave(...[read24.l, read24.r].map((x) => x.map((v) => v * 8388608))),
      16: interleave(...[float.l, float.r].map((x, side) => quantise(x, 16, { seed: side + 1 }))),
    };
    for (const bits of [24, 16]) {
      const width = bits / 8;
      const flac = await exportAs('FLAC', { menu: 'Bit depth', item: `${bits} bit` });
      check(flac.file.endsWith('.flac'), `FLAC ${bits} downloads`, flac.screen);
      const decoded = {
        Chrome: await inChrome(page, flac.bytes, rate, bits),
        afconvert: afconvert(flac.file, width),
        ffmpeg: ffmpeg(flac.file, width),
      };
      for (const [who, samples] of Object.entries(decoded)) {
        const n = differing(exact[bits], samples);
        check(n === 0, `FLAC ${bits} bit for bit in ${who}`, `${n} of ${samples.length} differ`);
      }
      say(
        `     FLAC ${bits}: ${flac.bytes.length} bytes, WAV 24 ${wav24.bytes.length}, ` +
          `export ${flac.seconds.toFixed(1)} s`
      );
    }
    await shot?.('finish-flac-done');
    const song = exact[24].map((v) => v >> 8);
    const source = meter(wav24.file);
    for (const kbps of [320, 128]) {
      const mp3 = await exportAs('MP3', {
        menu: 'MP3 quality',
        item: `MP3 quality: ${kbps} kbps`,
      });
      check(mp3.file.endsWith('.mp3'), `MP3 ${kbps} downloads`, mp3.screen);
      const decoded = {
        Chrome: await inChrome(page, mp3.bytes, rate, 16),
        afconvert: afconvert(mp3.file, 2),
        ffmpeg: ffmpeg(mp3.file, 2),
      };
      for (const [who, samples] of Object.entries(decoded)) {
        const extra = (samples.length - song.length) / 2;
        const late = lag(song, samples);
        check(
          extra === 0 && late === 0,
          `MP3 ${kbps} in ${who}: the song's length, on time`,
          `${extra} frames longer, ${late} frames late`
        );
      }
      const made = meter(mp3.file);
      const down = Number(/turned down ([\d.]+) dB/.exec(mp3.screen)?.[1] ?? 0);
      // The made-up song reads over at 128 kbps and not at 320.
      check(made.peak <= 0, `MP3 ${kbps} never reads over 0 dBTP`, `${made.peak} dBTP`);
      check(
        kbps === 320 ? down === 0 : down > 0 && down <= 1.5,
        `MP3 ${kbps}: ${kbps === 320 ? 'kept at the chosen loudness' : 'turned down, and says so'}`,
        `${down} dB`
      );
      say(
        `     MP3 ${kbps}: ${mp3.bytes.length} bytes, ${made.lufs} LUFS, true peak ${made.peak} dBTP ` +
          `(WAV: ${source.lufs} LUFS, ${source.peak} dBTP), turned down ${down} dB, export ${mp3.seconds.toFixed(1)} s`
      );
      // At 128 kbps LAME cuts the highest sounds, which the loudness meter counts for more.
      const allowed = kbps >= 320 ? 0.3 : 1;
      check(
        Math.abs(made.lufs + down - source.lufs) <= allowed,
        `MP3 ${kbps} loudness within ${allowed} LU`
      );
    }
    await shot?.('finish-mp3-done');

    // The online beta has no project file.
    const projectFile = async () => {
      const toggle = page.getByRole('switch', { name: /^Add the project file/ });
      if (process.env.STUDIO_BETA === '1') check((await toggle.count()) === 0, 'no project file');
      else await toggle.click();
    };
    // Several files: every one in the ZIP is converted; the project file keeps its own WAVs.
    await button('Export again').click();
    await page.getByRole('radio', { name: /^Stems/ }).click();
    await projectFile();
    const zip = await exportAs('FLAC');
    const inside = unzipSync(new Uint8Array(zip.bytes));
    const names = Object.keys(inside);
    const flacs = names.filter((n) => n.endsWith('.flac'));
    check(
      flacs.length > 1 && !names.some((n) => n.endsWith('.wav')),
      'stems come as FLAC files in a ZIP',
      names.join(' | ')
    );
    const stemsMp3 = await exportAs('MP3');
    const mp3s = Object.keys(unzipSync(new Uint8Array(stemsMp3.bytes)));
    check(
      mp3s.filter((n) => n.endsWith('.mp3')).length === flacs.length &&
        !stemsMp3.screen.includes('Peaks'),
      'and as MP3 files, with no peak claimed',
      stemsMp3.screen
    );
    const each = unzipSync(new Uint8Array(stemsMp3.bytes));
    for (const [name, data] of Object.entries(each).filter(([n]) => n.endsWith('.mp3'))) {
      const file = path.join(folder, `stem-${name}`);
      writeFileSync(file, data);
      const { peak } = meter(file);
      check(peak <= 0, `${name} in the ZIP reads 0 dBTP or less`, `${peak} dBTP`);
    }
    await button('Export again').click();
    await projectFile();
    await page.getByRole('radio', { name: /^The song/ }).click();
    // The bit depth was last set for FLAC (16), which WAV does not offer.
    const back = await exportAs('WAV');
    const header = back.bytes.readUInt16LE(34);
    check(header === 24, 'WAV after 16-bit FLAC is 24-bit', `${header} bit`);
    await button('Export again').click();
    await shot?.('finish-mp3-more');
    await page.getByRole('tab', { name: 'WAV', exact: true }).click();
  } finally {
    // SB_KEEP=1 leaves the downloads for a look.
    if (process.env.SB_KEEP) say(`     kept in ${folder}`);
    else rmSync(folder, { recursive: true, force: true });
  }
}
