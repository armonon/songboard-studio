// Identical kernel for live playback and offline bounce. Commands and buffers
// are prepared by the host. No messages, heap allocations or I/O in process.
export class Voice {
  constructor() {
    this.data = null;
    this.next = null;
    this.pos = 0;
    this.loop = null;
    this.bands = [1, 1, 1];
    this.target = [1, 1, 1];
    this.fx = new Float64Array(6);
    this.filter = 1;
    this.cutoff = 1;
    this.ramp = 0;
    this.fresh = false;
    this.gain = 0;
    this.to = 0;
    this.left = 0;
    this.playing = false;
  }
  apply(c) {
    if (c.next !== undefined) this.next = c.next;
    if (c.activate) {
      this.data = this.next;
      this.next = null;
    }
    if (c.data !== undefined) this.data = c.data;
    if (c.loop !== undefined) this.loop = c.loop;
    if (c.pos != null) {
      this.pos = c.pos;
      this.fx.fill(0);
    }
    // A start takes its tone at once, and so does a move that lands on the same frame: nothing
    // has been heard from there yet. Arrange replays it the same way.
    if (c.pos != null || c.instant) this.fresh = true;
    if (c.tone) {
      this.target = c.tone;
      this.cutoff = c.cutoff;
      this.ramp = this.fresh || !this.gain ? 1 : 240;
    }
    if (c.playing != null) this.playing = c.playing;
    if (c.gain != null) {
      this.to = c.gain;
      this.left = c.glide;
      if (!this.left) this.gain = c.gain;
    }
  }
  handoffTo(tail, frames) {
    tail.data = this.data;
    tail.pos = this.pos;
    tail.loop = this.loop;
    tail.fx.set(this.fx);
    for (let j = 0; j < 3; j++) tail.bands[j] = this.bands[j];
    tail.filter = this.filter;
    tail.ramp = 0;
    tail.playing = this.playing;
    tail.gain = this.gain;
    tail.to = 0;
    tail.left = frames;
    this.gain = 0;
  }
  channel(x, i) {
    // Complementary low/mid/high bands, followed by a one-pole low-pass.
    const v = this.fx;
    const low = (v[i] += 0.031 * (x - v[i]));
    const below = (v[i + 1] += 0.377 * (x - v[i + 1]));
    const y = this.bands[0] * low + this.bands[1] * (below - low) + this.bands[2] * (x - below);
    return (v[i + 2] += this.filter * (y - v[i + 2]));
  }
  mix(l, r, start, end, writeFrom = start) {
    if (end > start) this.fresh = false;
    const a = this.data?.[0];
    if (!a || !this.playing) return;
    const b = this.data[1] || a;
    const scale = a instanceof Int16Array ? 1 / 32768 : 1;
    const last = this.loop ? end : Math.min(end, start + a.length - this.pos);
    // Most blocks have constant gain, no tone shaping and no loop boundary.
    // Preserve operation order so the float bounce stays sample identical.
    if (
      !this.left &&
      !this.ramp &&
      this.pos + end - start <= a.length &&
      (!this.loop || this.pos + end - start <= this.loop.end) &&
      (this.gain === 0 ||
        (this.filter === 1 && this.bands[0] === 1 && this.bands[1] === 1 && this.bands[2] === 1))
    ) {
      const offset = this.pos - start;
      if (this.gain !== 0) {
        for (let i = Math.max(start, writeFrom); i < end; i++) {
          l[i] += a[offset + i] * scale * this.gain;
          r[i] += b[offset + i] * scale * this.gain;
        }
      }
      this.pos += end - start;
      return;
    }
    for (let i = start; i < last; i++) {
      if (this.loop && this.pos >= this.loop.end)
        this.pos =
          this.loop.start + ((this.pos - this.loop.end) % (this.loop.end - this.loop.start));
      if (this.ramp) {
        for (let j = 0; j < 3; j++) this.bands[j] += (this.target[j] - this.bands[j]) / this.ramp;
        this.filter += (this.cutoff - this.filter) / this.ramp--;
      }
      if (this.left > 0) {
        this.gain += (this.to - this.gain) / this.left--;
        if (!this.left) {
          this.gain = this.to;
          if (!this.gain) this.fx.fill(0);
        }
      }
      if (this.pos >= a.length) break;
      if (
        this.gain !== 0 &&
        (this.filter !== 1 || this.bands[0] !== 1 || this.bands[1] !== 1 || this.bands[2] !== 1)
      ) {
        const left = this.channel(a[this.pos] * scale, 0),
          right = this.channel(b[this.pos] * scale, 3);
        if (i >= writeFrom) {
          l[i] += left * this.gain;
          r[i] += right * this.gain;
        }
      } else if (this.gain !== 0 && i >= writeFrom) {
        l[i] += a[this.pos] * scale * this.gain;
        r[i] += b[this.pos] * scale * this.gain;
      }
      this.pos++;
    }
  }
}
if (typeof registerProcessor === 'function') {
  class LiveProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      // Three songs of four stems (SIDES in setFormat.js; a worklet cannot import it).
      this.voices = Array.from({ length: 12 }, () => new Voice());
      this.tails = Array.from({ length: 3 }, () => new Voice());
      this.queue = [];
      this.port.onmessage = ({ data }) => {
        if (data.cancel) this.queue = this.queue.filter((item) => item.at < data.cancel);
        if (data.changes) {
          data.at = Math.max(currentFrame, data.at);
          this.queue.push(data);
          this.queue.sort((a, b) => a.at - b.at);
          this.port.postMessage({ id: data.id, at: data.at });
        }
      };
    }
    process(_, outputs) {
      const l = outputs[0][0],
        r = outputs[0][1];
      let offset = 0;
      while (offset < l.length) {
        const next = this.queue[0];
        if (next && next.at <= currentFrame + offset) {
          for (let i = 0; i < next.changes.length; i++) {
            const c = next.changes[i];
            const voice = this.voices[c.index];
            if (c.handoff) {
              if (c.index % 4 === 0) voice.handoffTo(this.tails[c.index >> 2], c.glide);
              else voice.gain = 0;
            }
            voice.apply(c);
          }
          this.queue.shift();
        } else {
          const end = next ? Math.min(l.length, next.at - currentFrame) : l.length;
          for (let i = 0; i < this.voices.length; i++) this.voices[i].mix(l, r, offset, end);
          for (let i = 0; i < this.tails.length; i++) {
            const tail = this.tails[i];
            if (!tail.data) continue;
            const remaining = tail.left;
            tail.mix(l, r, offset, Math.min(end, offset + remaining));
            if (!tail.left || tail.left === remaining) tail.data = null;
          }
          offset = end;
        }
      }
      return true;
    }
  }
  registerProcessor('songboard-live', LiveProcessor);
}
