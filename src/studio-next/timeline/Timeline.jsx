import { LiveControls } from './LiveControls.jsx';
// The canvas timeline. It holds no project and plays no sound: it draws what it
// is given and hands back each edit as a new project.
//
//   <Timeline
//     project={project}            // see model.js
//     sources={{ id: source }}     // see sources.js
//     onCommit={(next) => …}       // one call per edit, so one undo step
//     onUndo={…} onRedo={…}
//     onSeek={(beat) => …}
//     onHearTake={(trackId, takeId, start, end) => …}
//     playheadBeat={0} playing={false} getPlayheadBeat={() => beat}
//     initialChosen={[id]} initialOpen={[trackId]}
//     recording={{ trackId, start, take }}   // liveTake.js: a take as it grows
//     // Without onUndo, Cmd/Ctrl+Z is left to the host.
//     api={ref}                    // { getView, setView, stats } for a host
//   />
//
// It takes its colours and type from the Blocks tokens, so it sits inside `.sb`
// with mock/blocks.css loaded. Moving around redraws the canvas without React.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { W, fill } from '../mock/words.js';
import { Data, cx } from '../mock/ui.jsx';
import {
  tempoMap,
  snapBeats,
  snapTo,
  keyStep,
  fitView,
  zoomAt,
  followView,
  xOf,
  barRange,
  barAt,
  clamp,
} from './grid.js';
import * as edit from './model.js';
import { layoutRows, headerHeight, hitTest, blocksInBox, PART_BARS, ROW_GAP } from './layout.js';
import { drawTimeline, readTheme, blockName } from './draw.js';
import { createPeaksCache, indexedDbStore } from './peaksCache.js';
import { secondsOf } from './sources.js';
import './timeline.css';

const NONE = new Set();
const DRAG_PX = 4;
const LONG_PRESS_MS = 450;
const EDGE_PX = 32; // a drag this close to an edge scrolls
const EDGE_STEP = 18; // pixels a frame at the very edge
const EDGE_DRAGS = new Set([
  'move',
  'trim',
  'fade',
  'repeat',
  'loop',
  'comp',
  'join',
  'marquee',
  'section',
]);
const NAMES = [W.sectionIntro, W.sectionVerse, W.sectionChorus, W.sectionOutro];
const PHRASES = { bar: W.oneBar, beat: W.beat, off: W.off };

const makeWorker = () =>
  new Worker(new URL('./peaks.worker.js', import.meta.url), { type: 'module' });

const readMetrics = (element) => {
  const style = getComputedStyle(element);
  const px = (name, otherwise) => parseFloat(style.getPropertyValue(name)) || otherwise;
  return {
    row: px('--row', 56),
    sections: px('--sbt-sections', 26),
    gap: 2,
    ruler: px('--sbt-ruler', 22),
  };
};

// A live set: a recording of Play, with a row for each stem of each song.
const isSet = (project) => project.tracks.some((t) => t.blocks.some((b) => b.live));
const endOf = (b) => b.start + b.length;
const LOW_ROW = 38; // the row of a short window, in blocks.css

export default function Timeline(props) {
  const {
    project,
    sources,
    onCommit,
    onSeek,
    onHearTake,
    playheadBeat = 0,
    playing = false,
    getPlayheadBeat,
    api,
    recording = null,
  } = props;
  const [renaming, setRenaming] = useState(null);
  const [chosen, setChosen] = useState(() => new Set(props.initialChosen));
  const [open, setOpen] = useState(() => new Set(props.initialOpen));
  const [focus, setFocus] = useState(null);
  const [snap, setSnap] = useState('bar');
  const [metrics, setMetrics] = useState({ row: 56, sections: 26, gap: 2, ruler: 22 });

  const rootRef = useRef(null);
  const stageRef = useRef(null);
  const canvasRef = useRef(null);
  const headsRef = useRef(null);
  const playheadRef = useRef(null);
  const overlayRef = useRef(null);
  const thumbXRef = useRef(null);
  const thumbYRef = useRef(null);

  // Everything the draw reads, kept current without re-creating the draw.
  const live = useRef({
    view: { pxPerBeat: 0, scrollBeat: 0, scrollY: 0 },
    size: { width: 0, height: 0 },
    preview: null,
    marquee: null,
    frame: 0,
    theme: null,
    cache: null,
    playhead: playheadBeat,
    stats: { draws: 0, lastMs: 0, rows: 0 },
    layout: null,
    layoutFor: [],
  });
  const state = useRef({});
  state.current = {
    project,
    sources,
    chosen,
    open,
    focus,
    snap,
    metrics,
    playing,
    onCommit,
    recording,
  };

  const layoutOf = useCallback((shown) => {
    const { open: openNow, metrics: m } = state.current;
    const L = live.current;
    const [a, b, c] = L.layoutFor;
    if (a !== shown || b !== openNow || c !== m) {
      L.layout = layoutRows(shown, openNow, m);
      L.layoutFor = [shown, openNow, m];
    }
    return L.layout;
  }, []);

  const sizeFor = useCallback(
    (shown) => {
      const L = live.current;
      const m = state.current.metrics;
      const rates = Object.values(state.current.sources).map((s) => s.sampleRate);
      return {
        width: L.size.width,
        height: L.size.height - headerHeight(m),
        contentHeight: layoutOf(shown).height,
        lengthBeats: shown.lengthBeats,
        bpm: tempoMap(shown.tempo).bpmAt(0),
        sampleRate: rates.length ? Math.max(...rates) : 48000,
      };
    },
    [layoutOf]
  );

  // Everything that moves with the view but is not on the canvas.
  const place = useCallback((shown) => {
    const L = live.current;
    const { view, size } = L;
    const { metrics: m, chosen: ids } = state.current;
    const top = headerHeight(m);
    const heads = headsRef.current;
    if (heads) {
      if (Math.abs(heads.scrollTop - view.scrollY) >= 1) heads.scrollTop = view.scrollY;
      // The mock's sign that there is more below.
      const more = view.scrollY < L.layout.height - (size.height - top) - 4;
      if (more) heads.dataset.more = 'y';
      else delete heads.dataset.more;
    }

    const head = playheadRef.current;
    if (head) {
      const x = xOf(view, L.playhead);
      head.style.display = x < -1 || x > size.width + 1 ? 'none' : '';
      head.style.transform = `translateX(${x}px)`;
    }

    const span = size.width / (view.pxPerBeat || 1);
    const thumb = (element, start, shownPart, whole, track) => {
      if (!element) return;
      const bar = element.parentElement;
      bar.style.visibility = shownPart >= whole - 1e-6 ? 'hidden' : 'visible';
      const length = Math.max(24, (shownPart / whole) * track);
      const at = (start / Math.max(1e-9, whole - shownPart)) * (track - length);
      if (bar.dataset.axis === 'x') {
        element.style.width = `${length}px`;
        element.style.transform = `translateX(${at}px)`;
      } else {
        element.style.height = `${length}px`;
        element.style.transform = `translateY(${at}px)`;
      }
    };
    const height = size.height - top;
    thumb(thumbXRef.current, view.scrollBeat, span, shown.lengthBeats, size.width);
    thumb(thumbYRef.current, view.scrollY, height, L.layout.height, height);

    const overlay = overlayRef.current;
    if (!overlay) return;
    const id = ids.size === 1 ? [...ids][0] : null;
    const found = id && edit.findBlock(shown, id);
    const row =
      found && L.layout.rows.find((r) => r.type === 'track' && r.track.id === found.track.id);
    const y = row ? row.y - view.scrollY : 0;
    if (!row || y < -row.h / 2 || y > height - row.h / 2) {
      overlay.style.display = 'none';
      return;
    }
    const b = found.block;
    const x = xOf(view, b.start);
    const w = b.length * view.pxPerBeat;
    overlay.style.display = '';
    overlay.style.transform = `translate(${x}px, ${top + y}px)`;
    overlay.style.width = `${w}px`;
    overlay.style.height = `${row.h}px`;
    // A handle whose edge is off screen is not there to take.
    const show = (selector, at, left) => {
      const element = overlay.querySelector(selector);
      if (!element) return;
      element.style.visibility = at < -1 || at > size.width + 1 ? 'hidden' : '';
      if (left !== undefined) element.style.left = `${left}px`;
    };
    show('.is-start.sb-handle-trim', x);
    show('.is-end.sb-handle-trim', x + w);
    show('.sb-handle-repeat', x + w);
    // With no fade yet the corner handles stand a little in, so they can be found.
    const fadeIn = b.fadeIn > 0 ? b.fadeIn * view.pxPerBeat : Math.min(w / 4, 24);
    const fadeOut = b.fadeOut > 0 ? b.fadeOut * view.pxPerBeat : Math.min(w / 4, 24);
    show('.is-in.sb-handle-fade', x + fadeIn, fadeIn - 14);
    show('.is-out.sb-handle-fade', x + w - fadeOut, w - fadeOut - 14);
  }, []);

  const draw = useCallback(() => {
    const L = live.current;
    L.frame = 0;
    const canvas = canvasRef.current;
    const { sources: src, chosen: ids, focus: focused, metrics: m } = state.current;
    const shown = L.preview ?? state.current.project;
    if (!canvas || !L.size.width || !L.theme || !L.cache) return;
    const layout = layoutOf(shown);
    const size = sizeFor(shown);
    if (!L.view.pxPerBeat) {
      // A set that was played opens with the whole recording in view.
      const beats = isSet(shown)
        ? Math.max(shown.beatsPerBar, ...shown.tracks.flatMap((t) => t.blocks.map(endOf)))
        : Math.min(shown.lengthBeats, 16 * shown.beatsPerBar);
      L.view = { pxPerBeat: L.size.width / beats, scrollBeat: 0, scrollY: 0 };
    }
    L.view = fitView(L.view, size);
    const started = performance.now();
    const ratio = window.devicePixelRatio || 1;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 16 * ratio, 4 * ratio);
    L.stats.rows = drawTimeline(ctx, {
      project: shown,
      layout,
      view: L.view,
      size: L.size,
      theme: L.theme,
      metrics: m,
      tempo: tempoMap(shown.tempo),
      sources: src,
      cache: L.cache,
      selection: ids,
      focus: focused,
      marquee: L.marquee,
      recording: state.current.recording,
    });
    place(shown);
    L.stats.draws += 1;
    L.stats.lastMs = performance.now() - started;
  }, [layoutOf, sizeFor, place]);

  const redraw = useCallback(() => {
    const L = live.current;
    if (!L.frame) L.frame = requestAnimationFrame(draw);
  }, [draw]);

  const setView = useCallback(
    (next) => {
      const L = live.current;
      const shown = L.preview ?? state.current.project;
      L.view = fitView({ ...L.view, ...next }, sizeFor(shown));
      redraw();
    },
    [redraw, sizeFor]
  );

  const zoomBy = useCallback(
    (factor, x = live.current.size.width / 2) => {
      const L = live.current;
      L.view = zoomAt(L.view, x, factor, sizeFor(L.preview ?? state.current.project));
      redraw();
    },
    [redraw, sizeFor]
  );

  // Cache and worker live as long as the timeline.
  useEffect(() => {
    const L = live.current;
    L.cache = createPeaksCache({
      makeWorker: props.makeWorker ?? makeWorker,
      store: props.peaksStore === undefined ? indexedDbStore() : props.peaksStore,
      onReady: redraw,
    });
    redraw();
    return () => {
      L.cache.close();
      cancelAnimationFrame(L.frame);
      L.frame = 0;
    };
    // The cache is made once; a new worker or store needs a new timeline.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const measure = () => {
      const L = live.current;
      const canvas = canvasRef.current;
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      const ratio = window.devicePixelRatio || 1;
      // A new width keeps the same stretch of the song on screen.
      if (L.size.width && width !== L.size.width) L.view.pxPerBeat *= width / L.size.width;
      L.size = { width, height };
      // 16 px spare each side and 4 above, for the focus ring at an edge.
      canvas.width = Math.round((width + 32) * ratio);
      canvas.height = Math.round((height + 8) * ratio);
      canvas.style.width = `${width + 32}px`;
      canvas.style.height = `${height + 8}px`;
      L.theme = readTheme(rootRef.current);
      const next = readMetrics(stageRef.current);
      const { project: shown } = state.current;
      if (isSet(shown)) {
        // Twelve rows for three songs: lower ones, so that more of the set is seen at once.
        const each = Math.floor((height - headerHeight(next)) / shown.tracks.length) - ROW_GAP;
        next.row = Math.min(next.row, Math.max(LOW_ROW, each));
      }
      setMetrics((old) => (Object.keys(next).every((k) => old[k] === next[k]) ? old : next));
      redraw();
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    document.fonts?.ready?.then(redraw);
    return () => observer.disconnect();
  }, [redraw]);

  // An edit or a new choice is drawn before the page is painted, so the handles
  // are never left a frame behind on the block that was chosen before.
  useLayoutEffect(() => {
    cancelAnimationFrame(live.current.frame);
    draw();
  }, [project, sources, chosen, open, focus, metrics, recording, draw]);

  // While a take comes in, it is drawn each frame and kept in view.
  useEffect(() => {
    if (!recording) return undefined;
    let frame = 0;
    const tick = () => {
      const L = live.current;
      const shown = L.preview ?? state.current.project;
      const tempo = tempoMap(shown.tempo);
      const end = tempo.beatAt(tempo.secondsAt(recording.start) + recording.take.seconds);
      L.view = followView(L.view, end, sizeFor(shown));
      redraw();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [recording, redraw, sizeFor]);

  // Blocks that are gone (deleted, or undone) are no longer chosen.
  useEffect(() => {
    setChosen((ids) => {
      const kept = [...ids].filter((id) => edit.findBlock(project, id));
      return kept.length === ids.size ? ids : new Set(kept);
    });
  }, [project]);

  // The playhead moves on its own; the canvas is redrawn only when the view does.
  useEffect(() => {
    const L = live.current;
    if (!playing || !getPlayheadBeat) {
      L.playhead = playheadBeat;
      redraw();
      return undefined;
    }
    let frame = 0;
    const tick = () => {
      L.playhead = getPlayheadBeat();
      const shown = L.preview ?? state.current.project;
      const next = followView(L.view, L.playhead, sizeFor(shown));
      if (next !== L.view) {
        L.view = next;
        redraw();
      } else if (playheadRef.current) {
        const x = xOf(L.view, L.playhead);
        playheadRef.current.style.display = x < -1 || x > L.size.width + 1 ? 'none' : '';
        playheadRef.current.style.transform = `translateX(${x}px)`;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, playheadBeat, getPlayheadBeat, redraw, sizeFor]);

  if (api) {
    api.current = {
      getView: () => ({ ...live.current.view }),
      setView,
      zoomBy,
      redraw,
      size: () => ({ ...live.current.size }),
      stats: () => ({ ...live.current.stats, peaks: live.current.cache?.stats() }),
    };
  }

  const step = () => snapBeats(state.current.snap, state.current.project.beatsPerBar);
  const sourceSeconds = useCallback((id) => secondsOf(state.current.sources[id]), []);
  const apply = (next) => {
    // Read from the ref: a kept list may hold an older render's `apply`.
    if (next !== state.current.project) state.current.onCommit?.(next);
  };

  // ── Edits ──────────────────────────────────────────────────────────────────
  const only = chosen.size === 1 ? edit.findBlock(project, [...chosen][0]) : null;
  const actions = {
    split: () =>
      apply(edit.splitBlocks(state.current.project, state.current.chosen, live.current.playhead)),
    duplicate: () => {
      const made = edit.duplicateBlocks(state.current.project, state.current.chosen);
      apply(made.project);
      setChosen(made.ids);
    },
    repeat: () => {
      const [id] = state.current.chosen;
      const found = state.current.chosen.size === 1 && edit.findBlock(state.current.project, id);
      if (found)
        apply(
          edit.repeatBlock(
            state.current.project,
            id,
            Math.round(edit.timesRepeated(found.block)) + 1
          )
        );
    },
    remove: () => apply(edit.deleteBlocks(state.current.project, state.current.chosen)),
    gain: (db) => apply(edit.addGain(state.current.project, state.current.chosen, db)),
    loopChosen: () => {
      const blocks = [...state.current.chosen].map(
        (id) => edit.findBlock(state.current.project, id)?.block
      );
      if (!blocks.length) return;
      apply(
        edit.setLoop(
          state.current.project,
          Math.min(...blocks.map((b) => b.start)),
          Math.max(...blocks.map((b) => b.start + b.length))
        )
      );
    },
  };

  // Brings a block or a beat into view, for the keyboard.
  const reveal = useCallback(
    (trackId, start) => {
      const L = live.current;
      const shown = state.current.project;
      const size = sizeFor(shown);
      const next = { ...L.view };
      const span = L.size.width / next.pxPerBeat;
      if (start < next.scrollBeat || start > next.scrollBeat + span * 0.9) {
        next.scrollBeat = start - span * 0.1;
      }
      const row = layoutOf(shown).rows.find((r) => r.type === 'track' && r.track.id === trackId);
      if (row) {
        if (row.y < next.scrollY) next.scrollY = row.y;
        else if (row.y + row.h > next.scrollY + size.height)
          next.scrollY = row.y + row.h - size.height;
      }
      setView(next);
    },
    [sizeFor, layoutOf, setView]
  );

  const choose = useCallback((id, add) => {
    setChosen((ids) => {
      if (!add) return new Set([id]);
      const next = new Set(ids);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleTakes = (trackId) =>
    setOpen((ids) => {
      const next = new Set(ids);
      if (next.has(trackId)) next.delete(trackId);
      else next.add(trackId);
      return next;
    });

  // ── Pointer ────────────────────────────────────────────────────────────────
  const gesture = useRef(null);
  const pointers = useRef(new Map());

  const pointIn = (event) => {
    const box = stageRef.current.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const endPreview = (keep) => {
    const L = live.current;
    const made = L.preview;
    L.preview = null;
    L.marquee = null;
    L.layoutFor = [];
    if (keep && made) apply(made);
    redraw();
  };
  const preview = (next) => {
    live.current.preview = next;
    redraw();
  };

  const begin = (event, g) => {
    gesture.current = g;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // A pointer that is already gone cannot be captured.
    }
  };

  const onPointerDown = (event) => {
    if (event.button > 0) return;
    const at = pointIn(event);
    pointers.current.set(event.pointerId, at);
    const L = live.current;
    if (pointers.current.size === 2) {
      // A second finger: whatever the first was doing is put back, and both zoom.
      clearTimeout(gesture.current?.timer);
      endPreview(false);
      const [a, b] = [...pointers.current.values()];
      gesture.current = {
        type: 'pinch',
        span: Math.max(20, Math.abs(a.x - b.x)),
        middle: (a.x + b.x) / 2,
      };
      return;
    }
    const touch = event.pointerType === 'touch';
    const hit = hitTest({
      project,
      layout: layoutOf(project),
      metrics,
      view: L.view,
      ...at,
      slack: touch ? 22 : 8,
    });
    const base = { at, hit, project, view: { ...L.view }, moved: false, touch };
    const add = event.shiftKey || event.metaKey || event.ctrlKey;
    if (hit.zone === 'block') {
      const already = chosen.has(hit.block.id);
      if (!touch) {
        if (add) choose(hit.block.id, true);
        else if (!already) choose(hit.block.id, false);
        const ids = already ? chosen : new Set(add ? [...chosen, hit.block.id] : [hit.block.id]);
        begin(event, { ...base, type: 'move', ids, collapse: already && !add });
      } else if (already) {
        begin(event, { ...base, type: 'move', ids: chosen });
      } else {
        // A finger that moves scrolls; one that stays picks the block up.
        const g = { ...base, type: 'pan' };
        g.timer = setTimeout(() => {
          if (gesture.current !== g || g.moved) return;
          const ids = new Set([...state.current.chosen, hit.block.id]);
          setChosen(ids);
          gesture.current = { ...base, type: 'move', ids };
          navigator.vibrate?.(8);
        }, LONG_PRESS_MS);
        begin(event, g);
      }
    } else if (hit.zone === 'repeat') {
      choose(hit.block.id, false);
      begin(event, { ...base, type: 'repeat', id: hit.block.id, block: hit.block });
    } else if (hit.zone === 'lane' || hit.zone === 'empty') {
      begin(event, { ...base, type: touch ? 'pan' : 'marquee', add });
    } else if (hit.zone === 'ruler') {
      begin(event, { ...base, type: 'loop' });
    } else if (hit.zone === 'section-edge') {
      begin(event, { ...base, type: 'section' });
    } else if (hit.zone === 'section') {
      const g = { ...base, type: 'press-section' };
      if (touch) {
        g.timer = setTimeout(() => {
          if (gesture.current !== g || g.moved) return;
          gesture.current = null;
          setRenaming(project.sections[hit.index].id);
        }, LONG_PRESS_MS);
      }
      begin(event, g);
    } else if (hit.zone === 'take') {
      begin(event, { ...base, type: 'comp' });
    } else if (hit.zone === 'join') {
      begin(event, { ...base, type: 'join' });
    } else if (hit.zone === 'pick') {
      begin(event, { ...base, type: touch ? 'pan' : 'none' });
    }
  };

  // Dragging a handle of the chosen block.
  const onHandleDown = (type, side) => (event) => {
    if (!only || event.button > 0) return;
    event.stopPropagation();
    pointers.current.set(event.pointerId, pointIn(event));
    begin(event, {
      type,
      side,
      id: only.block.id,
      block: only.block,
      at: pointIn(event),
      project,
      view: { ...live.current.view },
      moved: false,
    });
  };

  const onPointerMove = (event) => {
    if (!pointers.current.has(event.pointerId)) return;
    const at = pointIn(event);
    pointers.current.set(event.pointerId, at);
    const g = gesture.current;
    const L = live.current;
    if (!g) return;
    if (g.type === 'pinch') {
      if (pointers.current.size < 2) return;
      const [a, b] = [...pointers.current.values()];
      const span = Math.max(20, Math.abs(a.x - b.x));
      const middle = (a.x + b.x) / 2;
      L.view = {
        ...L.view,
        scrollBeat: L.view.scrollBeat - (middle - g.middle) / L.view.pxPerBeat,
      };
      zoomBy(span / g.span, middle);
      g.span = span;
      g.middle = middle;
      return;
    }
    if (!g.moved) {
      if (Math.hypot(at.x - g.at.x, at.y - g.at.y) < DRAG_PX) return;
      g.moved = true;
      clearTimeout(g.timer);
    }
    g.to = at;
    dragTo(g, at);
    if (EDGE_DRAGS.has(g.type) && !g.scrolling) scrollAtEdge(g);
  };

  // How far past the edge margin a drag is, -1 to 1 on each axis.
  const pastEdge = (g) => {
    const L = live.current;
    const along = (v, low, high) =>
      v < low
        ? Math.max(-1, (v - low) / EDGE_PX)
        : v > high
          ? Math.min(1, (v - high) / EDGE_PX)
          : 0;
    const rows = g.type === 'move' || g.type === 'marquee';
    return {
      x: along(g.to.x, EDGE_PX, L.size.width - EDGE_PX),
      y: rows
        ? along(g.to.y, headerHeight(state.current.metrics) + 8, L.size.height - EDGE_PX / 2)
        : 0,
    };
  };

  const scrollAtEdge = (g) => {
    const tick = () => {
      g.scrolling = false;
      if (gesture.current !== g) return;
      const L = live.current;
      const past = pastEdge(g);
      if (!past.x && !past.y) return;
      const before = L.view;
      setView({
        scrollBeat: before.scrollBeat + (past.x * EDGE_STEP) / before.pxPerBeat,
        scrollY: before.scrollY + past.y * EDGE_STEP,
      });
      if (L.view.scrollBeat !== before.scrollBeat || L.view.scrollY !== before.scrollY) {
        dragTo(g, g.to);
      }
      g.scrolling = true;
      requestAnimationFrame(tick);
    };
    const past = pastEdge(g);
    if (!past.x && !past.y) return;
    g.scrolling = true;
    requestAnimationFrame(tick);
  };

  const dragTo = (g, at) => {
    const L = live.current;
    const dx = at.x - g.at.x;
    const dy = at.y - g.at.y;
    const s = step();
    // What has scrolled by since the press counts as travel too.
    const scrolled = L.view.scrollBeat - g.view.scrollBeat;
    const rolled = L.view.scrollY - g.view.scrollY;
    const beats = scrolled + dx / L.view.pxPerBeat;
    const beat = L.view.scrollBeat + at.x / L.view.pxPerBeat;
    if (g.type === 'pan') {
      setView({
        scrollBeat: g.view.scrollBeat - dx / g.view.pxPerBeat,
        scrollY: g.view.scrollY - dy,
      });
    } else if (g.type === 'move') {
      const grabbed = g.hit.block;
      // The grabbed block's start lands on the grid.
      const delta = snapTo(grabbed.start + beats, s) - grabbed.start;
      const rows = Math.round((dy + rolled) / (state.current.metrics.row + 4));
      preview(edit.moveBlocks(g.project, g.ids, delta, rows));
    } else if (g.type === 'trim') {
      const from = g.side === 'start' ? g.block.start : g.block.start + g.block.length;
      preview(edit.trimBlock(g.project, g.id, g.side, snapTo(from + beats, s), sourceSeconds));
    } else if (g.type === 'fade') {
      const from = g.block[g.side];
      const value = from + (g.side === 'fadeIn' ? beats : -beats);
      preview(edit.setFade(g.project, g.id, g.side, snapTo(value, s && 0.25)));
    } else if (g.type === 'repeat') {
      const pass = g.block.repeat || g.block.length;
      preview(edit.repeatBlock(g.project, g.id, (g.block.length + beats) / pass));
    } else if (g.type === 'loop') {
      preview(edit.setLoop(g.project, snapTo(g.hit.beat, s), snapTo(beat, s)));
    } else if (g.type === 'section') {
      const section = g.project.sections[g.hit.index];
      preview(edit.moveSection(g.project, section.id, section.start + beats));
    } else if (g.type === 'comp') {
      const unit = s || 0.25;
      const low = Math.floor(Math.min(g.hit.beat, beat) / unit) * unit;
      const high = Math.ceil(Math.max(g.hit.beat, beat) / unit) * unit;
      preview(edit.pickTake(g.project, g.hit.track.id, g.hit.take.id, low, high));
    } else if (g.type === 'join') {
      preview(edit.moveJoin(g.project, g.hit.track.id, g.hit.index, snapTo(beat, s)));
    } else if (g.type === 'marquee') {
      L.marquee = {
        x0: g.at.x - scrolled * L.view.pxPerBeat,
        y0: g.at.y - rolled,
        x1: at.x,
        y1: at.y,
      };
      const inBox = blocksInBox(layoutOf(g.project), L.view, state.current.metrics, L.marquee);
      setChosen(g.add ? new Set([...chosen, ...inBox]) : inBox);
      redraw();
    }
  };

  const onPointerUp = (event) => {
    if (!pointers.current.delete(event.pointerId)) return;
    const g = gesture.current;
    if (!g) return;
    clearTimeout(g.timer);
    if (g.type === 'pinch') {
      if (pointers.current.size === 0) gesture.current = null;
      return;
    }
    gesture.current = null;
    if (event.type === 'pointercancel') {
      endPreview(false);
      return;
    }
    if (g.moved) {
      endPreview(true);
      return;
    }
    // A press that did not travel.
    const { hit } = g;
    if (g.type === 'move' && g.collapse) choose(hit.block.id, false);
    else if (g.type === 'pan' && hit.zone === 'block') choose(hit.block.id, false);
    else if (hit?.zone === 'lane' || hit?.zone === 'empty') {
      setChosen(NONE);
      onSeek?.(Math.max(0, snapTo(hit.beat, step())));
    } else if (g.type === 'loop') {
      onSeek?.(clamp(snapTo(hit.beat, step()), 0, project.lengthBeats));
    } else if (g.type === 'press-section') {
      apply(edit.setLoop(project, ...edit.sectionSpan(project, hit.index)));
    } else if (g.type === 'comp') {
      const part = project.beatsPerBar * PART_BARS;
      const from = Math.floor(hit.beat / part) * part;
      apply(edit.pickTake(project, hit.track.id, hit.take.id, from, from + part));
    }
  };

  // A section at this bar, named with the first of the usual names not in use.
  const addSectionAt = (beat) => {
    const now = state.current.project;
    const used = new Set(now.sections.map((s) => s.name));
    const name = NAMES.find((n) => !used.has(n)) ?? NAMES[now.sections.length % NAMES.length];
    apply(edit.addSection(now, beat, name));
  };

  // Twice on a section renames it; twice on the ruler starts one at that bar.
  const onDoubleClick = (event) => {
    const at = pointIn(event);
    const hit = hitTest({
      project,
      layout: layoutOf(project),
      metrics,
      view: live.current.view,
      ...at,
    });
    if (hit.zone === 'section' || hit.zone === 'section-edge') {
      setRenaming(project.sections[hit.index].id);
    } else if (hit.zone === 'ruler') addSectionAt(hit.beat);
  };

  const renamed = (name) => {
    if (renaming) apply(edit.renameSection(state.current.project, renaming, name));
    setRenaming(null);
    rootRef.current.focus({ preventScroll: true });
  };
  const renameBox = () => {
    const index = project.sections.findIndex((s) => s.id === renaming);
    if (index < 0) return null;
    const [from, to] = edit.sectionSpan(project, index);
    const view = live.current.view;
    return (
      <input
        className="sbt-rename"
        aria-label={W.renameTrack}
        defaultValue={project.sections[index].name}
        style={{
          left: Math.max(0, xOf(view, from) + 2),
          width: Math.max(120, (to - from) * view.pxPerBeat - 2),
          height: metrics.sections,
        }}
        autoFocus
        onFocus={(e) => e.target.select()}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onBlur={(e) => renamed(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') renamed(e.target.value);
          else if (e.key === 'Escape') setRenaming(null);
        }}
      />
    );
  };

  useEffect(() => {
    const stage = stageRef.current;
    const onWheel = (event) => {
      event.preventDefault();
      const L = live.current;
      const unit = event.deltaMode === 1 ? 16 : 1;
      if (event.ctrlKey || event.metaKey) {
        const box = stage.getBoundingClientRect();
        zoomBy(Math.exp(-event.deltaY * unit * 0.01), event.clientX - box.left);
        return;
      }
      const across = event.shiftKey ? event.deltaY : event.deltaX;
      const down = event.shiftKey ? 0 : event.deltaY;
      setView({
        scrollBeat: L.view.scrollBeat + (across * unit) / L.view.pxPerBeat,
        scrollY: L.view.scrollY + down * unit,
      });
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [setView, zoomBy]);

  const onThumbDown = (axis) => (event) => {
    event.stopPropagation();
    const from = axis === 'x' ? event.clientX : event.clientY;
    const view = { ...live.current.view };
    const L = live.current;
    const move = (e) => {
      const travel = (axis === 'x' ? e.clientX : e.clientY) - from;
      const shown = state.current.project;
      if (axis === 'x') {
        setView({ scrollBeat: view.scrollBeat + (travel / L.size.width) * shown.lengthBeats });
      } else {
        const height = L.size.height - headerHeight(state.current.metrics);
        setView({ scrollY: view.scrollY + (travel / height) * L.layout.height });
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ── Keyboard ───────────────────────────────────────────────────────────────
  const moveFocus = (dRow, dIndex) => {
    const tracks = project.tracks;
    const from = focus && edit.findBlock(project, focus);
    if (!from) return false;
    let target;
    if (dIndex) {
      target = from.track.blocks[from.track.blocks.indexOf(from.block) + dIndex];
    } else {
      for (let i = from.trackIndex + dRow; i >= 0 && i < tracks.length && !target; i += dRow) {
        // The block nearest in time on the next track that has any.
        target = [...tracks[i].blocks].sort(
          (a, b) => Math.abs(a.start - from.block.start) - Math.abs(b.start - from.block.start)
        )[0];
      }
    }
    if (!target) return true;
    rootRef.current.querySelector(`[data-block="${target.id}"]`)?.focus();
    return true;
  };

  const onKeyDown = (event) => {
    const { target, key } = event;
    if (target.closest('select, input, textarea')) return;
    const command = event.metaKey || event.ctrlKey;
    const done = () => event.preventDefault();
    if (command && key.toLowerCase() === 'z' && (props.onUndo || props.onRedo)) {
      done();
      (event.shiftKey ? props.onRedo : props.onUndo)?.();
    } else if (command && key.toLowerCase() === 'a') {
      done();
      setChosen(new Set(project.tracks.flatMap((t) => t.blocks.map((b) => b.id))));
    } else if (command) {
      return;
    } else if (key === 'Escape') {
      done();
      if (gesture.current) {
        clearTimeout(gesture.current.timer);
        gesture.current = null;
        endPreview(false);
      } else setChosen(NONE);
    } else if (key === 'Delete' || key === 'Backspace') {
      done();
      actions.remove();
    } else if (key === 's') actions.split();
    else if (key === 'd') actions.duplicate();
    else if (key === 'r') actions.repeat();
    else if (key === 'l') actions.loopChosen();
    else if (key === 'm') addSectionAt(live.current.playhead);
    else if (key === '[') actions.gain(-1);
    else if (key === ']') actions.gain(1);
    else if (key === '+' || key === '=') zoomBy(1.5);
    else if (key === '-') zoomBy(1 / 1.5);
    else if (key === '0') setView({ pxPerBeat: 0, scrollBeat: 0 });
    else if (key === 'Home') {
      done();
      onSeek?.(0);
      setView({ scrollBeat: 0 });
    } else if (target.dataset.block && key.startsWith('Arrow')) {
      done();
      const sideways = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
      const down = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
      if (event.altKey) {
        const ids = chosen.has(target.dataset.block) ? chosen : new Set([target.dataset.block]);
        if (!chosen.has(target.dataset.block)) setChosen(ids);
        apply(edit.moveBlocks(project, ids, sideways * keyStep(step(), project.beatsPerBar), down));
      } else moveFocus(down, sideways);
    }
  };

  // A block moved to another track is a new button; keep the keyboard on it.
  useEffect(() => {
    if (!focus) return;
    const button = rootRef.current.querySelector(`[data-block="${focus}"]`);
    if (button && document.activeElement === document.body) button.focus();
  }, [project, focus]);

  // Arrow keys on a handle move that edge by one step.
  const onHandleKey = (type, side) => (event) => {
    const way = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (!way || !only) return;
    event.preventDefault();
    event.stopPropagation();
    const b = only.block;
    const s = keyStep(step(), project.beatsPerBar);
    if (type === 'trim') {
      const from = side === 'start' ? b.start : b.start + b.length;
      apply(edit.trimBlock(project, b.id, side, from + way * s, sourceSeconds));
    } else if (type === 'fade') {
      apply(edit.setFade(project, b.id, side, b[side] + way * (side === 'fadeIn' ? 1 : -1)));
    } else {
      apply(edit.repeatBlock(project, b.id, Math.round(edit.timesRepeated(b)) + way));
    }
  };

  const layout = useMemo(() => layoutRows(project, open, metrics), [project, open, metrics]);
  const top = headerHeight(metrics);
  const handle = (type, side, className, label, min, max, now, text) => (
    <button
      type="button"
      role="slider"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={now}
      aria-valuetext={text}
      className={cx('sb-handle', className)}
      onPointerDown={onHandleDown(type, side)}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onHandleKey(type, side)}
    />
  );

  const bpb = project.beatsPerBar;
  const twoBars = (b) => b.repeat === 2 * bpb;
  const patternTrack =
    only && twoBars(only.block) ? only.track : project.tracks.find((t) => t.blocks.some(twoBars));
  const pattern = patternTrack && {
    track: patternTrack,
    block: only && twoBars(only.block) ? only.block : patternTrack.blocks.find(twoBars),
  };

  return (
    <div
      className={cx('sb-page sb-arrange sbt', recording && 'is-live')}
      ref={rootRef}
      onKeyDown={onKeyDown}
      tabIndex={-1}
    >
      <div className="sb-arrange-tools">
        <p className="sb-strong" aria-live="polite">
          {only ? <Data>{blockName(project, only.track, only.block)}</Data> : W.arrangeLine}
        </p>
        <button type="button" className="sb-btn sb-btn-plain" onClick={actions.split}>
          {W.splitHere}
        </button>
        <button
          type="button"
          className="sb-btn sb-btn-plain"
          disabled={!chosen.size}
          onClick={actions.duplicate}
        >
          {W.duplicateBlock}
        </button>
        <button
          type="button"
          className="sb-btn sb-btn-plain"
          disabled={!only}
          onClick={actions.repeat}
        >
          {W.repeatBlock}
        </button>
        <button
          type="button"
          className="sb-btn sb-btn-plain"
          disabled={!chosen.size}
          onClick={actions.remove}
        >
          {W.deleteBlock}
        </button>
        <span className="sb-spacer" />
        <span className="sbt-snap">
          <span className="sb-btn sb-btn-plain sb-choice" aria-hidden="true">
            <span>{fill(W.snapTo, PHRASES[snap])}</span>
            <svg className="sb-caret" viewBox="0 0 10 6">
              <path d="M0 0h10L5 6z" />
            </svg>
          </span>
          <select
            aria-label={fill(W.snapTo, PHRASES[snap])}
            value={snap}
            onChange={(e) => setSnap(e.target.value)}
          >
            {Object.entries(PHRASES).map(([value, words]) => (
              <option key={value} value={value}>
                {words}
              </option>
            ))}
          </select>
        </span>
      </div>

      <section className="sb-tracks sb-arrange-tracks sbt-body" aria-label={W.tracks}>
        <div className="sbt-grid" style={{ height: top + layout.height }}>
          <div className="sbt-heads" style={{ paddingTop: top }}>
            <div
              className="sbt-clip"
              ref={headsRef}
              onScroll={(e) => {
                const top = e.currentTarget.scrollTop;
                if (Math.abs(top - live.current.view.scrollY) >= 1) setView({ scrollY: top });
              }}
            >
              <div className="sbt-headlist" style={{ height: layout.height }}>
                {layout.rows.map((row) => (
                  <Head
                    key={row.key}
                    row={row}
                    y={row.y}
                    h={row.h}
                    open={open.has(row.track.id)}
                    bpb={project.beatsPerBar}
                    onToggle={toggleTakes}
                    onSet={(fields) => apply(edit.setTrack(project, row.track.id, fields))}
                    onHear={() =>
                      onHearTake?.(
                        row.track.id,
                        row.take.id,
                        row.take.start,
                        row.take.start + row.take.length
                      )
                    }
                    onDelete={() => apply(edit.deleteTake(project, row.track.id, row.take.id))}
                  />
                ))}
              </div>
              <i className="sb-moresign" aria-hidden="true" />
            </div>
          </div>
          <div
            className="sbt-stage"
            ref={stageRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={onDoubleClick}
          >
            <canvas ref={canvasRef} className="sbt-canvas" aria-hidden="true" />
            <span ref={playheadRef} className="sb-playhead sbt-playhead" aria-hidden="true" />
            {renaming && renameBox()}
            {only && (
              <div ref={overlayRef} className="sbt-chosen" style={{ display: 'none' }}>
                {handle(
                  'trim',
                  'start',
                  'sb-handle-trim is-start',
                  W.trimStart,
                  1,
                  barRange(only.block.start, only.block.length, bpb)[1],
                  barAt(only.block.start, bpb),
                  fill(W.barN, barAt(only.block.start, bpb))
                )}
                {handle(
                  'trim',
                  'end',
                  'sb-handle-trim is-end',
                  W.trimEnd,
                  barAt(only.block.start, bpb),
                  Math.ceil(project.lengthBeats / bpb),
                  barRange(only.block.start, only.block.length, bpb)[1],
                  fill(W.barN, barRange(only.block.start, only.block.length, bpb)[1])
                )}
                {handle(
                  'fade',
                  'fadeIn',
                  'sb-handle-fade is-in',
                  W.fadeIn,
                  0,
                  only.block.length,
                  only.block.fadeIn,
                  fill(W.beats, Math.round(only.block.fadeIn * 100) / 100)
                )}
                {handle(
                  'fade',
                  'fadeOut',
                  'sb-handle-fade is-out',
                  W.fadeOutHandle,
                  0,
                  only.block.length,
                  only.block.fadeOut,
                  fill(W.beats, Math.round(only.block.fadeOut * 100) / 100)
                )}
                {only.block.repeat > 0 &&
                  handle(
                    'repeat',
                    null,
                    'sb-handle-repeat',
                    W.repeatHandle,
                    1,
                    999,
                    Math.round(edit.timesRepeated(only.block)),
                    fill(W.repeatTimes, Math.round(edit.timesRepeated(only.block) * 100) / 100)
                  )}
              </div>
            )}
            <div className="sbt-scroll is-y" data-axis="y" aria-hidden="true" style={{ top }}>
              <span ref={thumbYRef} onPointerDown={onThumbDown('y')} />
            </div>
          </div>
        </div>
        <div className="sbt-scroll is-x" data-axis="x" aria-hidden="true">
          <span ref={thumbXRef} onPointerDown={onThumbDown('x')} />
        </div>
      </section>

      {only?.block.live ? (
        <LiveControls key={only.block.id} clip={only.block} project={project} apply={apply} />
      ) : (
        <div className="sb-arrange-foot">
          <p>{W.arrangeHint}</p>
          {pattern && (
            <p>
              <Data>
                {fill(
                  W.patternLine,
                  pattern.track.name,
                  Math.round(edit.timesRepeated(pattern.block))
                )}
              </Data>
            </p>
          )}
        </div>
      )}

      <Mirror
        project={project}
        chosen={chosen}
        open={open}
        focus={focus}
        onFocusBlock={(trackId, block) => {
          setFocus(block.id);
          reveal(trackId, block.start);
        }}
        onBlur={() => setFocus(null)}
        onChoose={choose}
        onLoop={(index) =>
          apply(
            edit.setLoop(state.current.project, ...edit.sectionSpan(state.current.project, index))
          )
        }
        onPick={(trackId, takeId, from, to) =>
          apply(edit.pickTake(state.current.project, trackId, takeId, from, to))
        }
        onSectionKey={(event, section) => {
          const way = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
          const now = state.current.project;
          if (event.key === 'F2') setRenaming(section.id);
          else if (event.key === 'Delete' || event.key === 'Backspace') {
            apply(edit.deleteSection(now, section.id));
          } else if (event.altKey && way) {
            apply(edit.moveSection(now, section.id, section.start + way * now.beatsPerBar));
          } else return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onJoin={(trackId, index, beat) =>
          apply(edit.moveJoin(state.current.project, trackId, index, beat))
        }
        step={() => keyStep(step(), state.current.project.beatsPerBar)}
      />
    </div>
  );
}

function Head({ row, y, h, open, bpb, onToggle, onSet, onHear, onDelete }) {
  const { track, take, type } = row;
  const style = { transform: `translateY(${y}px)`, height: h };
  if (type === 'take') {
    return (
      <div className="sbt-head is-take" style={style}>
        <span className="sbt-take-name">{fill(W.takeN, take.n)}</span>
        <button
          type="button"
          className="sb-btn sb-btn-plain"
          aria-label={fill(W.hearTake, take.n, ...barRange(take.start, take.length, bpb))}
          onClick={onHear}
        >
          ▶
        </button>
        <button
          type="button"
          className="sb-btn sb-btn-plain"
          aria-label={fill(W.deleteTake, take.n)}
          onClick={onDelete}
        >
          ×
        </button>
      </div>
    );
  }
  if (type === 'pick') {
    return (
      <div className="sbt-head is-take" style={style}>
        <span className="sbt-take-name">{W.yourPick}</span>
      </div>
    );
  }
  const name = (
    <>
      <span className="sb-chip" aria-hidden="true" />
      <span className="sb-track-words">
        <Data>{track.name}</Data>
        <small>{track.kind}</small>
      </span>
    </>
  );
  return (
    <div className={cx('sb-track-head sbt-head', `stem-${track.stem}`)} style={style}>
      {track.takes?.list.length ? (
        <button
          type="button"
          className="sb-btn sb-btn-clear sb-track-name"
          aria-expanded={open}
          onClick={() => onToggle(track.id)}
        >
          {name}
        </button>
      ) : (
        <span className="sb-btn sb-btn-clear sb-track-name">{name}</span>
      )}
      {[
        ['muted', 'sb-mute', W.mute, W.muteOf],
        ['solo', 'sb-solo', W.solo, W.soloOf],
      ].map(([field, className, word, spoken]) => (
        <button
          key={field}
          type="button"
          role="switch"
          aria-checked={Boolean(track[field])}
          aria-label={fill(spoken, track.name)}
          className={cx(
            'sb-btn sb-switch sb-btn-plain sb-small',
            className,
            track[field] && 'is-on'
          )}
          onClick={() => onSet({ [field]: !track[field] })}
        >
          <span className="sb-dot" aria-hidden="true" />
          <span>{word}</span>
        </button>
      ))}
    </div>
  );
}

// Every block, section, part and join by name, for the keyboard and a screen
// reader. The canvas draws where the focus is. One block is in the tab order;
// the arrows move between them.
const Mirror = memo(
  function Mirror({
    project,
    chosen,
    open,
    focus,
    onFocusBlock,
    onBlur,
    onChoose,
    onLoop,
    onSectionKey,
    onPick,
    onJoin,
    step,
  }) {
    const stop =
      focus ?? [...chosen][0] ?? project.tracks.find((t) => t.blocks.length)?.blocks[0].id ?? null;
    const bpb = project.beatsPerBar;
    return (
      <div className="sbt-mirror" id="sbt-mirror">
        {project.sections.length > 0 && (
          <ul aria-label={W.sections}>
            {project.sections.map((section, i) => {
              const [from, to] = edit.sectionSpan(project, i);
              return (
                <li key={section.id}>
                  <button
                    type="button"
                    onClick={() => onLoop(i)}
                    onKeyDown={(e) => onSectionKey(e, section)}
                  >
                    {fill(W.playSection, section.name, ...barRange(from, to - from, bpb))}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {project.tracks.map((track) => (
          <TrackMirror
            key={track.id}
            track={track}
            project={project}
            // Only what concerns this track, so the others are left alone.
            chosenKey={track.blocks
              .filter((b) => chosen.has(b.id))
              .map((b) => b.id)
              .join()}
            isOpen={open.has(track.id)}
            stop={track.blocks.some((b) => b.id === stop) ? stop : null}
            chosen={chosen}
            onFocusBlock={onFocusBlock}
            onBlur={onBlur}
            onChoose={onChoose}
            onPick={onPick}
            onJoin={onJoin}
            step={step}
          />
        ))}
      </div>
    );
  },
  // The callbacks only read current state, so new ones do not list it all again.
  (a, b) =>
    a.project === b.project && a.chosen === b.chosen && a.open === b.open && a.focus === b.focus
);

const TrackMirror = memo(
  function TrackMirror({
    project,
    track,
    chosen,
    isOpen,
    stop,
    onFocusBlock,
    onBlur,
    onChoose,
    onPick,
    onJoin,
    step,
  }) {
    const bpb = project.beatsPerBar;
    const part = bpb * PART_BARS;
    return (
      <ul aria-labelledby={`sbt-name-${track.id}`}>
        <li id={`sbt-name-${track.id}`}>
          <Data>{track.name}</Data>
        </li>
        {track.blocks.map((b) => (
          <li key={b.id}>
            <button
              type="button"
              data-block={b.id}
              tabIndex={b.id === stop ? 0 : -1}
              aria-pressed={chosen.has(b.id)}
              onFocus={() => onFocusBlock(track.id, b)}
              onBlur={onBlur}
              onClick={(e) => onChoose(b.id, e.shiftKey || e.metaKey || e.ctrlKey)}
            >
              {blockName(project, track, b)}
              {b.gain !== 0 && `, ${W.gain} ${b.gain} dB`}
            </button>
          </li>
        ))}
        {isOpen &&
          track.takes?.list.map((take) => {
            const parts = [];
            for (
              let at = Math.floor(take.start / part) * part;
              at < take.start + take.length;
              at += part
            ) {
              const from = Math.max(at, take.start);
              const to = Math.min(at + part, take.start + take.length);
              const bars = barRange(from, to - from, bpb);
              parts.push(
                <li key={`${take.id}-${at}`}>
                  <button
                    type="button"
                    aria-pressed={track.takes.pick.some(
                      (p) => p.takeId === take.id && p.start <= from + 1e-9 && p.end >= to - 1e-9
                    )}
                    onClick={() => onPick(track.id, take.id, from, to)}
                  >
                    {fill(W.usePart, take.n, ...bars)}
                  </button>
                </li>
              );
            }
            return parts;
          })}
        {isOpen &&
          track.takes?.pick.map((p, i) => {
            const take = track.takes.list.find((t) => t.id === p.takeId);
            const name = fill(W.pickPart, ...barRange(p.start, p.end - p.start, bpb), take.n);
            const joined = i > 0 && Math.abs(track.takes.pick[i - 1].end - p.start) < 1e-9;
            return (
              <li key={`pick-${p.start}`}>
                {joined ? (
                  <button
                    type="button"
                    role="slider"
                    aria-label={name}
                    aria-valuemin={1}
                    aria-valuemax={barAt(project.lengthBeats, bpb)}
                    aria-valuenow={barAt(p.start, bpb)}
                    aria-valuetext={fill(W.barN, barAt(p.start, bpb))}
                    onKeyDown={(e) => {
                      const way = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
                      if (!way) return;
                      e.preventDefault();
                      onJoin(track.id, i, p.start + way * step());
                    }}
                  >
                    {name}
                  </button>
                ) : (
                  <span>{name}</span>
                )}
              </li>
            );
          })}
      </ul>
    );
  },
  (a, b) =>
    a.track === b.track &&
    a.chosenKey === b.chosenKey &&
    a.isOpen === b.isOpen &&
    a.stop === b.stop &&
    a.project.beatsPerBar === b.project.beatsPerBar &&
    a.project.lengthBeats === b.project.lengthBeats
);
