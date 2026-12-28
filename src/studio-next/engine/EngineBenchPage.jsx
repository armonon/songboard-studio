import { useCallback, useEffect, useRef, useState } from 'react';
import { SEO } from '../../utils/seo';
import { buildScene, makeSource } from './benchScene';
import { engineBenchReport } from './engineBenchReport';
import { createEngineHost } from './engineHost';
import { M, barsAndBeats } from './engineProtocol';
import { readPlaybackStats, summariseStats, watchOutput } from './loadMeter';
import '../../studio-dsp/bench.css';

// Phase 1 of the web DAW: the engine bench. N tracks of generated audio through the C++ mixer
// in one AudioWorklet, with its load and dropout meter. Not linked from any menu.
// Address options: tracks, effects, tuners, drums, tempo, loop (0/1), seconds, level (0..1),
// hint (interactive | balanced | playback), measure (0 turns audio-thread timing off),
// clock (1 uses the fine clock when the page is cross-origin isolated), tone (0..1: a steady
// 1009 Hz tone at that level, added after the engine, for finding gaps in a recording of the
// speaker; see scripts/engine-gap-check.mjs).
const param = (name, fallback) => {
  const value = new URLSearchParams(globalThis.location?.search || '').get(name);
  return value == null || value === '' ? fallback : value;
};
const number = (name, fallback) => {
  const value = Number(param(name, fallback));
  return Number.isFinite(value) ? value : fallback;
};
const db = (value) => (value > 1e-6 ? `${(20 * Math.log10(value)).toFixed(1)} dB` : 'silent');
const wait = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

function offlineRender(message) {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./offlineRender.worker.js', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = ({ data }) => {
      worker.terminate();
      resolve(data);
    };
    worker.onerror = (event) => {
      worker.terminate();
      resolve({ error: event.message || 'The render worker failed.' });
    };
    worker.postMessage(message);
  });
}

export default function EngineBenchPage() {
  const [options, setOptions] = useState(() => ({
    tracks: number('tracks', 16),
    effects: number('effects', 2),
    tuners: number('tuners', 0),
    drums: param('drums', '1') !== '0',
    tempoChange: param('tempo', '1') !== '0',
    loop: param('loop', '1') !== '0',
  }));
  const [seconds, setSeconds] = useState(() => number('seconds', 600));
  const [level, setLevel] = useState(() => number('level', 0));
  const [hint, setHint] = useState(() => param('hint', 'interactive'));
  const [phase, setPhase] = useState('idle');
  const [message, setMessage] = useState('');
  const [live, setLive] = useState(null);
  const [result, setResult] = useState(null);
  const [copied, setCopied] = useState(false);
  const engine = useRef(null);
  const results = useRef({});
  const measure = param('measure', '1') !== '0';
  const wantClock = param('clock', '0') === '1';
  const tone = Math.max(0, Math.min(1, number('tone', 0)));

  const close = useCallback(async () => {
    const e = engine.current;
    engine.current = null;
    if (e) await e.context.close().catch(() => {});
  }, []);
  useEffect(() => () => void close(), [close]);

  const open = useCallback(
    async (lead = 0.3) => {
      await close();
      const context = new AudioContext({ latencyHint: hint });
      const scene = buildScene({ ...options, sampleRate: context.sampleRate });
      const host = await createEngineHost(context, scene.config);
      const gain = context.createGain();
      gain.gain.value = level;
      host.node.connect(gain).connect(context.destination);
      if (tone > 0) {
        const oscillator = new OscillatorNode(context, { frequency: 1009 });
        const toneGain = new GainNode(context, { gain: tone });
        oscillator.connect(toneGain).connect(context.destination);
        oscillator.start();
      }
      host.setMeasuring(measure);
      await context.resume();
      for (const { slot, kind } of scene.sources)
        await host.loadSource(slot, makeSource(kind, context.sampleRate).channels);
      const base = host.schedule(scene.commands, lead);
      engine.current = { context, host, gain, scene, base };
      return engine.current;
    },
    [close, hint, level, measure, options, tone]
  );

  const describe = (e) => ({
    userAgent: navigator.userAgent,
    sampleRate: e.context.sampleRate,
    latencyHint: hint,
    baseLatency: e.context.baseLatency,
    outputLatency: e.context.outputLatency,
    visibility: document.visibilityState,
    focused: document.hasFocus(),
    level,
    tone,
    isolated: e.host.isolated,
    sharedMemory: e.host.sharedMemory,
    engineLatency: e.host.mirror()[M.latency] || e.host.info.latency,
    engineBytes: e.host.info.engineBytes,
    memoryBytes: e.host.info.memoryBytes,
  });

  const publish = useCallback((e, part) => {
    results.current = { ...results.current, ...part, scene: e.scene.options, device: describe(e) };
    setResult({ ...results.current });
    // describe reads the present state on purpose; it is not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function start() {
    try {
      setMessage('');
      setPhase('starting');
      results.current = {};
      setResult(null);
      await open();
      setPhase('running');
    } catch (error) {
      setMessage(String(error?.message || error));
      setPhase('idle');
    }
  }

  async function stop() {
    await close();
    setPhase('idle');
    setLive(null);
  }

  // The live read-out: ten times a second from the mirror. A timer, not animation frames,
  // so it also runs when the window is behind others.
  useEffect(() => {
    if (phase !== 'running' && phase !== 'timing') return undefined;
    const timer = setInterval(() => {
      const e = engine.current;
      if (!e) return;
      const m = e.host.mirror();
      const stats = summariseStats(e.host.stats(), e.context.sampleRate);
      setLive({
        position: barsAndBeats(m[M.posBeats], m[M.sigNum] || 4, m[M.sigDen] || 4),
        beats: m[M.posBeats],
        bpm: m[M.bpm],
        playing: m[M.playing] === 1,
        master: Math.max(m[M.masterPeakL], m[M.masterPeakR]),
        limiter: m[M.limiterGain],
        tracks: Array.from({ length: e.scene.config.tracks }, (_, t) => m[M.chains + 2 * t]),
        dropped: m[M.droppedBlocks],
        late: m[M.lateCommands],
        stats,
        playback: readPlaybackStats(e.context),
      });
    }, 100);
    return () => clearInterval(timer);
  }, [phase]);

  async function timedRun() {
    const e = engine.current;
    if (!e) return;
    setPhase('timing');
    const stopClock = wantClock ? e.host.startFineClock() : null;
    await wait(0.3);
    e.host.resetStats();
    e.context.playbackStats?.resetLatency?.();
    const before = readPlaybackStats(e.context);
    const watch = watchOutput(e.context);
    let limiterLow = 1;
    const low = setInterval(() => {
      limiterLow = Math.min(limiterLow, e.host.mirror()[M.limiterGain] || 1);
    }, 250);
    await wait(seconds);
    clearInterval(low);
    const stats = e.host.stats();
    const page = watch.stop();
    const after = readPlaybackStats(e.context);
    const m = e.host.mirror();
    stopClock?.();
    const worker = await offlineRender({
      bytes: e.host.bytes,
      options: { ...e.scene.options, sampleRate: e.context.sampleRate },
      frames: Math.round(20 * e.context.sampleRate),
      keepAudio: false,
    });
    publish(e, {
      run: {
        seconds,
        measured: measure,
        budgetMs: (128 * 1000) / e.context.sampleRate,
        load: measure ? summariseStats(stats, e.context.sampleRate) : null,
        playback: after && {
          ...after,
          underrunEvents: after.underrunEvents - before.underrunEvents,
          underrunSeconds: after.underrunSeconds - before.underrunSeconds,
        },
        page,
        worker,
        mirror: {
          droppedBlocks: m[M.droppedBlocks],
          droppedFrames: m[M.droppedFrames],
          lateCommands: m[M.lateCommands],
          queueFull: m[M.queueFull],
          fxRefused: m[M.fxRefused],
          loopWraps: m[M.loopWraps],
          drumHits: m[M.drumHits],
          limiterLow,
        },
      },
    });
    setPhase('running');
  }

  // Offline equals live: a fresh engine plays the scene while the worklet records its own
  // output; the same scene is then rendered in a worker and the two are compared.
  async function compareOffline() {
    try {
      setPhase('starting');
      const length = 12;
      const e = await open(0.5);
      const frames = Math.round(length * e.context.sampleRate);
      const recording = e.host.capture(e.base, frames);
      setPhase('timing');
      const liveAudio = await recording;
      const lateCommands = e.host.mirror()[M.lateCommands];
      const offline = await offlineRender({
        bytes: e.host.bytes,
        options: { ...e.scene.options, sampleRate: e.context.sampleRate },
        frames,
        keepAudio: true,
      });
      let compare;
      if (offline.error) compare = { error: offline.error };
      else {
        let largest = 0;
        let different = 0;
        let peak = 0;
        for (let i = 0; i < frames; i += 1) {
          const a = Math.abs(liveAudio.left[i] - offline.left[i]);
          const b = Math.abs(liveAudio.right[i] - offline.right[i]);
          if (a > 0) different += 1;
          if (b > 0) different += 1;
          largest = Math.max(largest, a, b);
          peak = Math.max(peak, Math.abs(liveAudio.left[i]), Math.abs(liveAudio.right[i]));
        }
        compare = {
          seconds: length,
          frames,
          largest,
          different,
          peak,
          lateCommands,
          renderSeconds: offline.seconds,
        };
      }
      publish(e, { compare });
      setPhase('running');
    } catch (error) {
      setMessage(String(error?.message || error));
      setPhase('idle');
    }
  }

  const report = result ? engineBenchReport(result) : '';
  useEffect(() => {
    window.__satEngineBench = { phase, message, result, report };
  }, [phase, message, result, report]);

  const set = (key) => (event) =>
    setOptions((old) => ({
      ...old,
      [key]: event.target.type === 'checkbox' ? event.target.checked : Number(event.target.value),
    }));
  const idle = phase === 'idle';
  const stats = live?.stats;

  return (
    <div className="sat-bench">
      <SEO
        title="Engine bench"
        description="Mixer engine bench for the Sattari web studio."
        noindex
      />
      <h1>Engine bench</h1>
      <p>
        This page runs the Sattari mixer engine in this browser with generated audio and measures
        how much of the device it uses and whether any audio is missed. Nothing is recorded from the
        microphone and nothing is sent anywhere.
      </p>

      <h2>Scene</h2>
      <p>
        <label>
          Tracks{' '}
          <input
            type="number"
            min="1"
            max="32"
            value={options.tracks}
            onChange={set('tracks')}
            disabled={!idle}
          />
        </label>{' '}
        <label>
          Effects on each{' '}
          <input
            type="number"
            min="0"
            max="7"
            value={options.effects}
            onChange={set('effects')}
            disabled={!idle}
          />
        </label>{' '}
        <label>
          Tracks with the tuner{' '}
          <input
            type="number"
            min="0"
            max="8"
            value={options.tuners}
            onChange={set('tuners')}
            disabled={!idle}
          />
        </label>
      </p>
      <p>
        <label>
          <input type="checkbox" checked={options.drums} onChange={set('drums')} disabled={!idle} />{' '}
          Drums on the last track
        </label>{' '}
        <label>
          <input
            type="checkbox"
            checked={options.tempoChange}
            onChange={set('tempoChange')}
            disabled={!idle}
          />{' '}
          Tempo changes
        </label>{' '}
        <label>
          <input type="checkbox" checked={options.loop} onChange={set('loop')} disabled={!idle} />{' '}
          Loop
        </label>
      </p>
      <p>
        <label>
          Output level (0 to 1){' '}
          <input
            type="number"
            min="0"
            max="1"
            step="0.05"
            value={level}
            onChange={(event) => {
              const value = Math.max(0, Math.min(1, Number(event.target.value) || 0));
              setLevel(value);
              if (engine.current) engine.current.gain.gain.value = value;
            }}
          />
        </label>{' '}
        <label>
          Latency setting{' '}
          <select value={hint} onChange={(event) => setHint(event.target.value)} disabled={!idle}>
            <option value="interactive">interactive</option>
            <option value="balanced">balanced</option>
            <option value="playback">playback</option>
          </select>
        </label>
      </p>
      <p>
        {idle ? (
          <button type="button" className="sat-bench-main" onClick={start}>
            Start
          </button>
        ) : (
          <button type="button" onClick={stop} disabled={phase === 'starting'}>
            Stop
          </button>
        )}{' '}
        <label>
          Seconds{' '}
          <input
            type="number"
            min="5"
            value={seconds}
            onChange={(event) => setSeconds(Math.max(5, Number(event.target.value) || 5))}
          />
        </label>{' '}
        <button type="button" onClick={timedRun} disabled={phase !== 'running'}>
          Start a timed run
        </button>{' '}
        <button
          type="button"
          onClick={compareOffline}
          disabled={phase === 'starting' || phase === 'timing'}
        >
          Compare offline with live
        </button>
      </p>
      {message && <p className="sat-bench-warn">{message}</p>}
      {phase === 'timing' && (
        <p className="sat-bench-note">Measuring. Leave this window as it is.</p>
      )}

      {live && (
        <>
          <h2>Now</h2>
          <table>
            <tbody>
              <tr>
                <th scope="row">Position</th>
                <td>
                  Bar {live.position.bar}, beat {live.position.beat}.{live.position.sixteenth} at{' '}
                  {live.bpm.toFixed(1)} bpm {live.playing ? '' : '(stopped)'}
                </td>
              </tr>
              <tr>
                <th scope="row">Master level</th>
                <td>
                  {db(live.master)}; limiter gain {live.limiter.toFixed(2)}
                </td>
              </tr>
              <tr>
                <th scope="row">Track levels</th>
                <td>
                  {live.tracks.map((peak, index) => (
                    <span
                      // The tracks never reorder.

                      key={index}
                      title={`Track ${index + 1}: ${db(peak)}`}
                      style={{
                        display: 'inline-block',
                        width: 8,
                        marginRight: 2,
                        background: '#111',
                        height: Math.max(
                          1,
                          Math.min(40, 40 + 20 * Math.log10(Math.max(peak, 1e-4)) * 0.5)
                        ),
                      }}
                    />
                  ))}
                </td>
              </tr>
              <tr>
                <th scope="row">Engine load, each block</th>
                <td>
                  {stats?.fineClock
                    ? `p50 ${stats.p50Ms?.toFixed(3)} ms, p95 ${stats.p95Ms?.toFixed(3)} ms, max ${stats.maxMs.toFixed(3)} ms of ${stats.budgetMs.toFixed(2)} ms`
                    : 'No fine clock on the audio thread here; a timed run measures the engine in a worker.'}
                </td>
              </tr>
              <tr>
                <th scope="row">Missed audio, counted by this page</th>
                <td>
                  {stats
                    ? `${stats.steps.length} steps, ${stats.lostMs.toFixed(1)} ms; longest wait between callbacks ${stats.longestCallMs.toFixed(0)} ms`
                    : 'not measuring'}
                </td>
              </tr>
              <tr>
                <th scope="row">Missed audio, counted by the browser</th>
                <td>
                  {live.playback
                    ? `${live.playback.underrunEvents} events, ${(live.playback.underrunSeconds * 1000).toFixed(1)} ms`
                    : 'this browser does not say'}
                </td>
              </tr>
              <tr>
                <th scope="row">Engine counters</th>
                <td>
                  dropped clip blocks {live.dropped}, late commands {live.late}
                </td>
              </tr>
            </tbody>
          </table>
        </>
      )}

      {result && (
        <>
          <h2>Results</h2>
          <p>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard?.writeText(report).catch(() => {});
                setCopied(true);
              }}
            >
              Copy results
            </button>{' '}
            {copied && <span role="status">Copied.</span>}
          </p>
          <textarea readOnly rows={18} value={report} aria-label="Results" />
        </>
      )}
    </div>
  );
}
