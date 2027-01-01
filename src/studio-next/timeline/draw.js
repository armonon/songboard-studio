// Draws the sections, the ruler and the rows onto one canvas, in the Blocks
// look. Only what is in the window is drawn. Colours and type come in as
// `theme`, read from the tokens; nothing here names a colour.
import { W, fill } from '../mock/words.js';
import { rulerMarks, xOf, barRange, clamp } from './grid.js';
import { headerHeight, visibleRows, repeatEnds, PART_BARS } from './layout.js';
import { sectionSpan } from './model.js';
import { peakBetween } from './peaks.js';
import { readSource } from './sources.js';

const scratch = new Float32Array(4096);

export const readTheme = (element) => {
  const style = getComputedStyle(element);
  const token = (name) => style.getPropertyValue(name).trim();
  return {
    bg: token('--sd-bg'),
    text: token('--sd-text'),
    dim: token('--sd-dim'),
    record: token('--sd-record'),
    surface: token('--sd-surface'),
    panel: token('--sd-panel'),
    control: token('--sd-control'),
    line: token('--sd-line-soft'),
    display: token('--display'),
    body: token('--body'),
    stem: Object.fromEntries(
      ['vox', 'drm', 'bas', 'oth', 'gtr', 'key'].map((s) => [s, token(`--sd-block-${s}`)])
    ),
  };
};

const box = (ctx, x, y, w, h, r) => {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)));
  else ctx.rect(x, y, w, h);
};

// Where in its source (in samples) a block is at `beat`.
const sampleAt = (tempo, b, source, beat) => {
  let seconds;
  if (b.repeat > 0) {
    const into = (((beat - b.start + b.phase) % b.repeat) + b.repeat) % b.repeat;
    seconds = b.offset + (into * 60) / tempo.bpmAt(b.start);
  } else {
    seconds = b.offset + tempo.secondsAt(beat) - tempo.secondsAt(b.start);
  }
  return seconds * source.sampleRate;
};

const rawPeak = (source, from, to) => {
  const got = readSource(
    source,
    from,
    scratch.subarray(0, clamp(Math.ceil(to - from), 1, scratch.length))
  );
  let top = 0;
  for (let i = 0; i < got; i += 1) top = Math.max(top, Math.abs(scratch[i]));
  return top;
};

// The waveform inside a block: upright bars about six pixels apart, fixed to the
// block so they do not shimmer while scrolling; a line through the samples
// once they are wide enough to see.
const drawWave = (
  ctx,
  { b, view, tempo, source, peaks, left, right, y, h, beatsPerBar, colour }
) => {
  if (!source || h <= 2 || right - left < 1) return;
  const x0 = xOf(view, b.start);
  const samplesPerPx = (source.sampleRate * 60) / tempo.bpmAt(b.start) / view.pxPerBeat;
  const gain = 10 ** (b.gain / 20);
  const middle = y + h / 2;
  if (samplesPerPx <= 4) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const step = Math.min(1, Math.max(samplesPerPx, 0.125));
    let first = true;
    for (let x = left; x <= right; x += Math.max(1, step / samplesPerPx)) {
      const at = sampleAt(tempo, b, source, view.scrollBeat + x / view.pxPerBeat);
      const got = readSource(source, at, scratch.subarray(0, 1));
      const v = got ? clamp(scratch[0] * gain, -1, 1) : 0;
      if (first) ctx.moveTo(x, middle - (v * h) / 2);
      else ctx.lineTo(x, middle - (v * h) / 2);
      first = false;
    }
    ctx.stroke();
    return;
  }
  // A whole number of bars across the block, as the pictures draw them.
  const base = clamp((view.pxPerBeat * beatsPerBar) / 10, 3, 7);
  const whole = b.length * view.pxPerBeat;
  const pitch = whole > 16 ? (whole - 8) / Math.max(1, Math.round(whole / base)) : base;
  const first = x0 + 4;
  const width = (pitch * 2) / 3;
  ctx.fillStyle = colour;
  for (let k = Math.max(0, Math.floor((left - first) / pitch)); first + k * pitch < right; k += 1) {
    const x = first + k * pitch;
    if (x + width < left) continue;
    const at = sampleAt(tempo, b, source, view.scrollBeat + x / view.pxPerBeat);
    const to = at + samplesPerPx * pitch;
    let peak = peaks ? peakBetween(peaks, at, to) : null;
    if (peak === null) {
      // Finer than the coarsest bucket needs the samples; with no peaks yet, a
      // wide stretch waits as a flat line rather than reading it here.
      peak = to - at <= scratch.length ? rawPeak(source, at, to) : 0;
    }
    const tall = Math.max(1, Math.min(1, peak * gain) * h * 0.92);
    ctx.fillRect(x, middle - tall / 2, Math.min(width, right - x), tall);
  }
};

const drawBlock = (ctx, args, b, stem, y, h, chosen, focused) => {
  const { view, theme, tempo, size, sources, cache, beatsPerBar } = args;
  const x = xOf(view, b.start);
  const w = Math.max(1, b.length * view.pxPerBeat);
  if (x > size.width || x + w < 0) return;
  const left = Math.max(x, -8);
  const right = Math.min(x + w, size.width + 8);
  ctx.fillStyle = theme.stem[stem] || theme.control;
  box(ctx, left, y, right - left, h, 6);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = theme.bg;
  ctx.stroke();

  const source = sources[b.sourceId];
  const pad = 8; // the pictures' inset: a 1 px rim and 7 px of air
  drawWave(ctx, {
    b,
    view,
    tempo,
    source,
    peaks: source ? cache.get(source) : null,
    left: Math.max(x + 3, 0),
    right: Math.min(x + w - 3, size.width),
    y: y + pad,
    h: h - pad * 2,
    beatsPerBar,
    colour: theme.text,
  });

  if (b.live?.points.length) {
    const rate = 48000;
    const shift = b.live.pos - (b.offset * rate * b.live.offsetTempo) / b.live.initial;
    const toX = (at) => x + ((((at + shift) / rate) * b.live.initial) / 60) * view.pxPerBeat;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, y, right - left, h);
    ctx.clip();
    ctx.beginPath();
    let level = y + h - 4;
    for (const p of b.live.points) {
      ctx.lineTo(toX(p.at), level);
      level = y + h - 4 - Math.min(1, p.gain) * (h - 8);
      ctx.lineTo(toX(p.at + p.glide), level);
    }
    ctx.lineTo(right, level);
    ctx.lineWidth = 4;
    ctx.strokeStyle = theme.bg;
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = theme.text;
    ctx.stroke();
    ctx.restore();
  }
  ctx.strokeStyle = theme.text;
  if (b.repeat > 0) {
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    for (
      let beat = b.start - b.phase + b.repeat;
      beat < b.start + b.length - 1e-6;
      beat += b.repeat
    ) {
      const at = xOf(view, beat);
      if (at < 0 || at > size.width) continue;
      ctx.moveTo(at, y);
      ctx.lineTo(at, y + h);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.lineWidth = 1;
  if (b.fadeIn > 0) {
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x + b.fadeIn * view.pxPerBeat, y);
    ctx.stroke();
  }
  if (b.fadeOut > 0) {
    ctx.beginPath();
    ctx.moveTo(x + w, y + h);
    ctx.lineTo(x + w - b.fadeOut * view.pxPerBeat, y);
    ctx.stroke();
  }
  if (b.gain !== 0 && w > 80) {
    const label = `${W.gain} ${b.gain > 0 ? '+' : '−'}${Math.abs(b.gain)} dB`;
    ctx.font = `700 11px ${theme.display}`;
    const wide = ctx.measureText(label).width + 8;
    const at = Math.max(x, 0) + 4;
    ctx.fillStyle = theme.bg;
    box(ctx, at, y + 3, wide, 16, 3);
    ctx.fill();
    ctx.fillStyle = theme.text;
    ctx.textBaseline = 'middle';
    ctx.fillText(label, at + 4, y + 11.5);
  }
  if (chosen) {
    ctx.lineWidth = 2;
    box(ctx, x + 1, y + 1, Math.max(0, w - 2), h - 2, 5);
    ctx.stroke();
  }
  if (focused) {
    ctx.lineWidth = 3;
    box(ctx, x - 2, y - 2, w + 4, h + 4, 8);
    ctx.stroke();
  }
};

const laneBack = (ctx, { view, size, theme, project }, y, h, colour = theme.surface) => {
  const from = Math.max(-8, xOf(view, 0));
  const to = Math.min(size.width, xOf(view, project.lengthBeats));
  ctx.fillStyle = colour;
  box(ctx, from, y, Math.max(0, to - from), h, 6);
  ctx.fill();
};

// A take's sound over its own length, cut into Parts; the parts used are ink.
const drawTake = (ctx, args, row, y) => {
  const { view, theme, tempo, size, sources, cache, beatsPerBar } = args;
  const { take, track } = row;
  const source = sources[take.sourceId];
  const peaks = source ? cache.get(source) : null;
  const part = beatsPerBar * PART_BARS;
  const picks = track.takes.pick.filter((p) => p.takeId === take.id);
  const cuts = new Set([take.start, take.start + take.length]);
  for (let at = Math.ceil(take.start / part) * part; at < take.start + take.length; at += part)
    cuts.add(at);
  for (const p of picks) {
    cuts.add(p.start);
    cuts.add(p.end);
  }
  const edges = [...cuts].sort((a, b) => a - b);
  const b = { ...take, gain: 0, repeat: 0, phase: 0 };
  for (let i = 0; i + 1 < edges.length; i += 1) {
    const x = xOf(view, edges[i]);
    const w = (edges[i + 1] - edges[i]) * view.pxPerBeat;
    if (x > size.width || x + w < 0) continue;
    const used = picks.some((p) => edges[i] >= p.start - 1e-9 && edges[i + 1] <= p.end + 1e-9);
    ctx.fillStyle = used ? theme.text : theme.panel;
    box(
      ctx,
      Math.max(x, -8) + 1,
      y,
      Math.max(0, Math.min(x + w, size.width + 8) - Math.max(x, -8) - 2),
      row.h,
      5
    );
    ctx.fill();
    drawWave(ctx, {
      b,
      view,
      tempo,
      source,
      peaks,
      left: Math.max(x + 6, 0),
      right: Math.min(x + w - 6, size.width),
      y: y + 6,
      h: row.h - 12,
      beatsPerBar,
      colour: used ? theme.bg : theme.dim,
    });
  }
};

const drawPick = (ctx, args, row, y) => {
  const { view, theme, size } = args;
  laneBack(ctx, args, y, row.h);
  const { list, pick } = row.track.takes;
  pick.forEach((p, i) => {
    const take = list.find((t) => t.id === p.takeId);
    if (!take) return;
    const seconds = args.tempo.secondsAt(p.start) - args.tempo.secondsAt(take.start);
    const b = {
      start: p.start,
      length: p.end - p.start,
      sourceId: take.sourceId,
      offset: take.offset + seconds,
      gain: 0,
      fadeIn: 0,
      fadeOut: 0,
      repeat: 0,
      phase: 0,
    };
    drawBlock(ctx, args, b, row.track.stem, y, row.h, false, false);
    // The join with the part before: an ink bar that can be dragged.
    if (i > 0 && Math.abs(pick[i - 1].end - p.start) < 1e-9) {
      const x = xOf(view, p.start);
      if (x < -4 || x > size.width + 4) return;
      ctx.fillStyle = theme.text;
      box(ctx, x - 3, y, 6, row.h, 3);
      ctx.fill();
    }
  });
};

// A take as it is recorded: the block grows with what has arrived.
const drawRecording = (ctx, args, row, y) => {
  const { view, theme, tempo, size, recording, beatsPerBar } = args;
  const { take, start } = recording;
  const from = tempo.secondsAt(start);
  const x = xOf(view, start);
  const w = xOf(view, tempo.beatAt(from + take.seconds)) - x;
  if (w < 1 || x > size.width || x + w < 0) return;
  ctx.fillStyle = theme.stem[row.track.stem] || theme.control;
  box(ctx, x, y, w, row.h, 6);
  ctx.fill();
  const pitch = clamp((view.pxPerBeat * beatsPerBar) / 10, 3, 7);
  const tall = row.h - 16;
  ctx.fillStyle = theme.text;
  for (let at = x + 4; at + (pitch * 2) / 3 <= x + w - 2; at += pitch) {
    if (at < -pitch || at > size.width) continue;
    const seconds = tempo.secondsAt(view.scrollBeat + at / view.pxPerBeat) - from;
    const sample = seconds * take.sampleRate;
    const span = (pitch / view.pxPerBeat) * (60 / tempo.bpmAt(start)) * take.sampleRate;
    const h = Math.max(1, Math.min(1, take.peak(sample, sample + span)) * tall * 0.92);
    ctx.fillRect(at, y + row.h / 2 - h / 2, (pitch * 2) / 3, h);
  }
  ctx.strokeStyle = theme.record;
  ctx.lineWidth = 2;
  box(ctx, x + 1, y + 1, Math.max(0, w - 2), row.h - 2, 5);
  ctx.stroke();
};

const drawSections = (ctx, args) => {
  const { project, view, size, theme, metrics } = args;
  ctx.textBaseline = 'middle';
  project.sections.forEach((section, i) => {
    const [from, to] = sectionSpan(project, i);
    const x = xOf(view, from) + 2;
    const w = (to - from) * view.pxPerBeat - 2;
    if (x > size.width || x + w < 0 || w < 1) return;
    ctx.save();
    box(ctx, x, 0, w, metrics.sections, 6);
    ctx.fillStyle = theme.control;
    ctx.fill();
    ctx.clip();
    ctx.fillStyle = theme.text;
    ctx.font = `700 12.5px ${theme.display}`;
    ctx.fillText(section.name, Math.max(x, 0) + 10, metrics.sections / 2 + 0.5);
    ctx.restore();
  });
};

const drawRuler = (ctx, args) => {
  const { view, size, theme, metrics, beatsPerBar } = args;
  const top = metrics.sections + metrics.gap;
  ctx.font = `500 11px ${theme.body}`;
  ctx.textBaseline = 'middle';
  for (const mark of rulerMarks(view, size.width, beatsPerBar)) {
    if (mark.x < -40 || mark.x > size.width || mark.beat >= args.project.lengthBeats) continue;
    ctx.fillStyle = theme.line;
    ctx.fillRect(
      mark.x,
      mark.strong ? top : top + metrics.ruler / 2,
      1,
      mark.strong ? metrics.ruler : metrics.ruler / 2
    );
    if (mark.label) {
      ctx.fillStyle = theme.dim;
      ctx.fillText(mark.label, mark.x + 5, top + metrics.ruler / 2);
    }
  }
};

// args: { project, layout, view, size: { width, height }, theme, metrics, tempo,
//         sources, cache, selection, focus, marquee }
export const drawTimeline = (ctx, input) => {
  const args = { ...input, beatsPerBar: input.project.beatsPerBar };
  const { view, size, metrics, layout, selection, focus, theme, project, marquee } = args;
  ctx.clearRect(-16, -4, size.width + 32, size.height + 8);
  drawSections(ctx, args);
  drawRuler(ctx, args);

  const top = headerHeight(metrics);
  const rows = visibleRows(layout, view.scrollY, size.height - top);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-16, top - (view.scrollY ? 0 : 3), size.width + 32, size.height - top + 6);
  ctx.clip();
  for (const row of rows) {
    const y = top + row.y - view.scrollY;
    if (row.type === 'take') drawTake(ctx, args, row, y);
    else if (row.type === 'pick') drawPick(ctx, args, row, y);
    else {
      laneBack(ctx, args, y, row.h);
      for (const b of row.track.blocks) {
        drawBlock(ctx, args, b, row.track.stem, y, row.h, selection.has(b.id), focus === b.id);
      }
      if (args.recording?.trackId === row.track.id) drawRecording(ctx, args, row, y);
      for (const b of repeatEnds(row.track)) {
        const x = xOf(view, b.start + b.length);
        if (x < -10 || x > size.width + 10) continue;
        ctx.beginPath();
        ctx.arc(x, y + row.h / 2, 9, 0, Math.PI * 2);
        ctx.fillStyle = theme.text;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = theme.bg;
        ctx.stroke();
      }
    }
  }
  ctx.restore();

  if (project.loop) {
    const x = xOf(view, project.loop.start);
    const w = (project.loop.end - project.loop.start) * view.pxPerBeat;
    const from = metrics.sections + metrics.gap;
    const bottom = Math.min(size.height, top + layout.height - view.scrollY);
    ctx.fillStyle = theme.text;
    ctx.fillRect(x, from, w, 4);
    ctx.fillRect(x, from, 2, bottom - from);
    ctx.fillRect(x + w - 2, from, 2, bottom - from);
  }
  if (marquee) {
    ctx.strokeStyle = theme.text;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(marquee.x0, marquee.y0, marquee.x1 - marquee.x0, marquee.y1 - marquee.y0);
    ctx.setLineDash([]);
  }
  return rows.length;
};

// What a screen reader hears for a block.
export const blockName = (project, track, b) => {
  const [from, to] = barRange(b.start, b.length, project.beatsPerBar);
  return fill(W.blockOf, track.name, from, to);
};
