// The effects bench (bench.html): one effect of the rack on a looping sound.
// Open with the development server: /src/studio-next/fx/bench.html
import '../mock/blocks.css';
import './bench.css';
import catalog from './catalog.json';
import { eqResponse } from './eqResponse.js';
import { createFxNode } from './fxHost.js';
import { presetValues } from './fxModule.js';

const $ = (id) => document.getElementById(id);
let context;
let fx;
let source;
let fileBuffer;
let playing = false;
let bypass = false;
let values = [];
let generation = 0; // a newer choice makes an older, slower start give up

const info = () => catalog.find((t) => t.id === $('effect').value);
const option = (value, text) =>
  Object.assign(document.createElement('option'), { value, textContent: text });
const say = (text) => ($('status').textContent = text);
const transport = () => ({ bpm: Number($('bpm').value) || 100, beat: 0, playing });

/** Four seconds of generated sound: none of it is a recording. */
function madeLoop(kind) {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(2, rate * 4, rate);
  const l = buffer.getChannelData(0);
  const r = buffer.getChannelData(1);
  let phase = 0;
  for (let i = 0; i < l.length; i += 1) {
    const t = i / rate;
    if (kind === 'clicks') {
      l[i] = r[i] = i % rate === 0 ? 0.8 : 0;
      continue;
    }
    const note = t % 2 < 1.4 ? 220 * (t % 4 < 2 ? 1 : 1.5) : 0;
    phase += (2 * Math.PI * note * (1 + 0.004 * Math.sin(2 * Math.PI * 5.5 * t))) / rate;
    let voice = 0;
    if (note) for (let h = 1; h <= 8; h += 1) voice += Math.sin(phase * h) / h;
    const beat = t % 0.5;
    const kick = 0.4 * Math.exp(-beat * 18) * Math.sin(2 * Math.PI * 55 * beat);
    const hat = (t + 0.25) % 0.5 < 0.03 ? 0.15 : 0.002;
    l[i] = 0.14 * voice + kick + hat * (Math.random() * 2 - 1);
    r[i] = 0.12 * voice + kick + hat * (Math.random() * 2 - 1);
  }
  return buffer;
}

function connectSource() {
  source?.stop();
  source?.disconnect();
  source = null;
  if (!playing) return;
  const kind = $('source').value;
  if (kind === 'file' && !fileBuffer) {
    say('Choose a file first');
    return;
  }
  source = context.createBufferSource();
  source.buffer = kind === 'file' ? fileBuffer : madeLoop(kind);
  source.loop = true;
  source.connect(fx.node);
  source.start();
  say('Playing');
}

async function loadEffect() {
  if (!context) return;
  const mine = (generation += 1);
  const made = await createFxNode(context, info(), {
    bypass,
    transport: transport(),
    onState: ({ latency, readings }) => mine === generation && showReadings(latency, readings),
  });
  if (mine !== generation) {
    made.destroy();
    return;
  }
  fx?.destroy();
  fx = made;
  info().params.forEach((p, i) => fx.setParam(p.id, values[i]));
  fx.node.connect(context.destination);
  connectSource();
}

function showReadings(latency, readings) {
  const rows = [
    ['Delay added (samples)', latency],
    ...info().readings.map((name, i) => [name, readings[i].toFixed(2)]),
  ];
  $('readings').replaceChildren(
    ...rows.flatMap(([name, value]) => [
      Object.assign(document.createElement('dt'), { textContent: name }),
      Object.assign(document.createElement('dd'), { textContent: value }),
    ])
  );
}

/** A frequency slider moves in ratios; everything else in equal steps. */
const toSlider = (p, v) => (p.log ? Math.log(v / p.min) / Math.log(p.max / p.min) : v);
const fromSlider = (p, v) => (p.log ? p.min * (p.max / p.min) ** v : v);
const shown = (p, v) =>
  `${Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)}${p.unit ? ` ${p.unit}` : ''}`;

function set(i, value) {
  values[i] = value;
  fx?.setParam(info().params[i].id, value);
  drawCurve();
}

function control(p, i) {
  const label = document.createElement('label');
  const title = document.createElement('span');
  title.textContent = p.name;
  let input;
  if (p.kind === 'choice') {
    input = document.createElement('select');
    p.choices.split('|').forEach((name, n) => input.append(option(n, name)));
    input.value = String(values[i]);
    input.onchange = () => set(i, Number(input.value));
    label.append(title, input);
  } else if (p.kind === 'toggle') {
    input = document.createElement('button');
    input.type = 'button';
    const paint = () => {
      input.textContent = `${p.name}: ${values[i] ? 'on' : 'off'}`;
      input.setAttribute('aria-pressed', String(!!values[i]));
    };
    input.onclick = () => {
      set(i, values[i] ? 0 : 1);
      paint();
    };
    paint();
    return input;
  } else {
    input = document.createElement('input');
    input.type = 'range';
    input.min = p.log ? 0 : p.min;
    input.max = p.log ? 1 : p.max;
    input.step = 'any';
    input.value = toSlider(p, values[i]);
    input.setAttribute('aria-label', p.name);
    const value = document.createElement('output');
    const paint = () => {
      value.textContent = shown(p, values[i]);
      input.setAttribute('aria-valuetext', value.textContent);
    };
    input.oninput = () => {
      set(i, fromSlider(p, Number(input.value)));
      paint();
    };
    paint();
    label.append(title, input, value);
  }
  return label;
}

function drawCurve() {
  const canvas = $('curve');
  canvas.hidden = info().id !== 'eq';
  if (canvas.hidden) return;
  const g = canvas.getContext('2d');
  const style = getComputedStyle(canvas);
  const { width, height } = canvas;
  const hz = Array.from({ length: width }, (_, x) => 20 * 1000 ** (x / (width - 1)));
  const db = eqResponse(
    Object.fromEntries(info().params.map((p, i) => [p.id, values[i]])),
    hz,
    context?.sampleRate
  );
  const y = (v) => height / 2 - (v / 24) * (height / 2);
  g.clearRect(0, 0, width, height);
  g.strokeStyle = style.getPropertyValue('--sd-line');
  g.fillStyle = style.getPropertyValue('--sd-dim');
  g.lineWidth = 1;
  for (const mark of [-12, 0, 12]) {
    g.beginPath();
    g.moveTo(0, y(mark));
    g.lineTo(width, y(mark));
    g.stroke();
    g.fillText(`${mark > 0 ? '+' : ''}${mark} dB`, 4, y(mark) - 3);
  }
  g.strokeStyle = style.getPropertyValue('--sd-text');
  g.lineWidth = 2;
  g.beginPath();
  db.forEach((v, x) => (x ? g.lineTo(x, y(v)) : g.moveTo(x, y(v))));
  g.stroke();
}

function showEffect(presetName) {
  values = presetValues(info(), presetName);
  $('controls').replaceChildren(...info().params.map(control));
  $('readings').replaceChildren();
  drawCurve();
}

$('effect').replaceChildren(...catalog.map((t) => option(t.id, t.name)));
const fillPresets = () =>
  $('preset').replaceChildren(
    option('', 'As made'),
    ...info().presets.map((p) => option(p.name, p.name))
  );

$('effect').onchange = () => {
  fillPresets();
  showEffect();
  loadEffect().catch((error) => say(error.message));
};
$('preset').onchange = () => {
  showEffect($('preset').value || undefined);
  info().params.forEach((p, i) => fx?.setParam(p.id, values[i]));
};
$('source').onchange = () => {
  $('file-label').hidden = $('source').value !== 'file';
  if (fx) connectSource();
};
$('file').onchange = async () => {
  const [file] = $('file').files;
  if (!file) return;
  context ??= new AudioContext();
  try {
    fileBuffer = await context.decodeAudioData(await file.arrayBuffer());
    if (fx) connectSource();
  } catch {
    say('That file could not be read as sound');
  }
};
$('bpm').onchange = () => fx?.setTransport(transport());
$('bypass').onclick = () => {
  bypass = !bypass;
  $('bypass').textContent = `Bypass: ${bypass ? 'on' : 'off'}`;
  $('bypass').setAttribute('aria-pressed', String(bypass));
  fx?.setBypass(bypass);
};
$('play').onclick = async () => {
  playing = !playing;
  $('play').textContent = playing ? 'Stop' : 'Play';
  $('play').setAttribute('aria-pressed', String(playing));
  try {
    context ??= new AudioContext();
    await context.resume();
    if (!fx) await loadEffect();
    else {
      fx.setTransport(transport());
      connectSource();
    }
    if (!playing) say('Stopped');
  } catch (error) {
    say(error.message);
  }
};

fillPresets();
showEffect();
