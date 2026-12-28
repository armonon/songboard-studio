// Time on the timeline: the tempo map (beats to seconds and back), snapping,
// the view (which beats are on screen at what zoom) and the ruler.
// Blocks, loops, sections and takes are all placed in beats; only audio has seconds.

export const tempoMap = (tempo = [{ beat: 0, bpm: 120 }]) => {
  // The first point always starts the song, whatever beat it names.
  const points = [...tempo]
    .sort((x, y) => x.beat - y.beat)
    .map((point, i) => ({ beat: i === 0 ? 0 : point.beat, bpm: point.bpm }));
  let seconds = 0;
  const segments = points.map((point, i) => {
    if (i > 0) seconds += ((point.beat - points[i - 1].beat) * 60) / points[i - 1].bpm;
    return { ...point, seconds };
  });
  const find = (key, value) => {
    let low = 0;
    let high = segments.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (segments[mid][key] <= value) low = mid;
      else high = mid - 1;
    }
    return segments[low];
  };
  return {
    bpmAt: (beat) => find('beat', beat).bpm,
    secondsAt: (beat) => {
      const s = find('beat', beat);
      return s.seconds + ((beat - s.beat) * 60) / s.bpm;
    },
    beatAt: (time) => {
      const s = find('seconds', time);
      return s.beat + ((time - s.seconds) * s.bpm) / 60;
    },
  };
};
// Snap choices, in beats. 0 is off.
export const snapBeats = (snap, beatsPerBar) =>
  snap === 'bar' ? beatsPerBar : snap === 'beat' ? 1 : 0;

export const snapTo = (beat, step) => (step > 0 ? Math.round(beat / step) * step : beat);

// The step a key press moves by: the snap, or a sixteenth of a bar with snap off.
export const keyStep = (step, beatsPerBar) => (step > 0 ? step : beatsPerBar / 16);

export const barAt = (beat, beatsPerBar) => Math.floor(beat / beatsPerBar + 1e-9) + 1;

// The bars a stretch touches, as people say them: "bars 9 to 12".
export const barRange = (start, length, beatsPerBar) => [
  barAt(start, beatsPerBar),
  Math.max(barAt(start, beatsPerBar), Math.ceil((start + length) / beatsPerBar - 1e-9)),
];

export const MAX_PX_PER_SAMPLE = 8;

export const zoomLimits = ({ width, lengthBeats, bpm, sampleRate }) => {
  const min = width / Math.max(1, lengthBeats);
  return { min, max: Math.max(min, (MAX_PX_PER_SAMPLE * sampleRate * 60) / bpm) };
};

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// view: { pxPerBeat, scrollBeat, scrollY }. Keeps it inside the song and the zoom limits.
export const fitView = (view, size) => {
  const { min, max } = zoomLimits(size);
  const pxPerBeat = clamp(view.pxPerBeat, min, max);
  const span = size.width / pxPerBeat;
  return {
    pxPerBeat,
    scrollBeat: clamp(view.scrollBeat, 0, Math.max(0, size.lengthBeats - span)),
    scrollY: clamp(view.scrollY, 0, Math.max(0, size.contentHeight - size.height)),
  };
};

// Zooms by `factor` keeping the beat under `x` where it is.
export const zoomAt = (view, x, factor, size) => {
  const beat = view.scrollBeat + x / view.pxPerBeat;
  const { min, max } = zoomLimits(size);
  const pxPerBeat = clamp(view.pxPerBeat * factor, min, max);
  return fitView({ ...view, pxPerBeat, scrollBeat: beat - x / pxPerBeat }, size);
};

export const xOf = (view, beat) => (beat - view.scrollBeat) * view.pxPerBeat;
export const beatOf = (view, x) => view.scrollBeat + x / view.pxPerBeat;

// Ruler marks on screen. Bars are numbered every 1, 2, 4, 8 ... bars so numbers
// never crowd; beats are marked once they are wide enough to aim at.
export const rulerMarks = (view, width, beatsPerBar) => {
  const barWidth = beatsPerBar * view.pxPerBeat;
  let every = 1;
  while (barWidth * every < 28) every *= 2;
  const marks = [];
  const end = beatOf(view, width);
  const showBeats = view.pxPerBeat >= 36;
  const step = showBeats ? 1 : beatsPerBar * every;
  for (let beat = Math.floor(view.scrollBeat / step) * step; beat <= end; beat += step) {
    const bar = barAt(beat, beatsPerBar);
    const inBar = Math.round(beat - (bar - 1) * beatsPerBar);
    marks.push({
      beat,
      x: xOf(view, beat),
      label:
        inBar === 0 ? String(bar) : showBeats && view.pxPerBeat >= 60 ? `${bar}.${inBar + 1}` : '',
      strong: inBar === 0,
    });
  }
  return marks;
};

// Where the view should be for the playhead to stay seen: it moves a screen at a
// time, so a frame that only moves the playhead redraws nothing.
export const followView = (view, playheadBeat, size) => {
  const x = xOf(view, playheadBeat);
  if (x >= 0 && x <= size.width * 0.9) return view;
  const span = size.width / view.pxPerBeat;
  return fitView({ ...view, scrollBeat: playheadBeat - span * 0.1 }, size);
};
