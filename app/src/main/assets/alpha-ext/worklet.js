/* ALPHA audio-thread processors: noise gate + pitch shifter (run off the page's main thread) */
class AlphaGate extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "threshold", defaultValue: -50, minValue: -100, maxValue: 0, automationRate: "k-rate" }];
  }
  constructor() {
    super();
    this.env = 0; this.g = 1; this.hold = 0; this.open = true;
    this.att = 1 - Math.exp(-1 / (sampleRate * 0.002));
    this.rel = 1 - Math.exp(-1 / (sampleRate * 0.06));
    this.envRel = Math.exp(-1 / (sampleRate * 0.02));
    this.holdN = Math.round(sampleRate * 0.1);
  }
  process(inputs, outputs, params) {
    const inp = inputs[0] && inputs[0][0];
    const out = outputs[0] && outputs[0][0];
    if (!inp || !out) return true;
    const th = Math.pow(10, params.threshold[0] / 20);
    const thClose = th * 0.7;
    let env = this.env, g = this.g, hold = this.hold, open = this.open;
    for (let i = 0; i < inp.length; i++) {
      const s = inp[i];
      const a = s < 0 ? -s : s;
      env = a > env ? a : env * this.envRel;
      if (env > th) { open = true; hold = this.holdN; }
      else if (env < thClose) { if (hold > 0) hold--; else open = false; }
      const target = open ? 1 : 0.05;
      g += (target - g) * (target > g ? this.att : this.rel);
      out[i] = s * g;
    }
    this.env = env; this.g = g; this.hold = hold; this.open = open;
    return true;
  }
}
registerProcessor("alpha-gate", AlphaGate);

class AlphaPitch extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "ratio", defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: "k-rate" }];
  }
  constructor() {
    super();
    this.size = 16384;
    this.buf = new Float32Array(this.size);
    this.w = 0;
    this.phase = 0;
    this.win = Math.round(sampleRate * 0.045);
  }
  tap(delay) {
    let pos = this.w - 1 - delay;
    while (pos < 0) pos += this.size;
    const i0 = pos | 0;
    const frac = pos - i0;
    const i1 = (i0 + 1) % this.size;
    return this.buf[i0] * (1 - frac) + this.buf[i1] * frac;
  }
  process(inputs, outputs, params) {
    const inp = inputs[0] && inputs[0][0];
    const out = outputs[0] && outputs[0][0];
    if (!inp || !out) return true;
    const step = (1 - params.ratio[0]) / this.win;
    const win = this.win;
    for (let i = 0; i < inp.length; i++) {
      this.buf[this.w] = inp[i];
      this.w = (this.w + 1) % this.size;
      let p = this.phase + step;
      if (p >= 1) p -= 1; else if (p < 0) p += 1;
      this.phase = p;
      let p2 = p + 0.5; if (p2 >= 1) p2 -= 1;
      const wA = 0.5 - 0.5 * Math.cos(6.283185307179586 * p);
      out[i] = this.tap(p * win) * wA + this.tap(p2 * win) * (1 - wA);
    }
    return true;
  }
}
registerProcessor("alpha-pitch", AlphaPitch);
