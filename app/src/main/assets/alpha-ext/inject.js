/* ALPHA Mic Booster — v9 audio engine (runs in page main-world) */
(function () {
  if (window.__ALPHA_ENGINE__) return;
  window.__ALPHA_ENGINE__ = true;
  const TAG = "ALPHA";

  // ---------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------
  let state = {
    enabled: true,

    // Gain / Booster
    autoGainMax: false,          // 1-100x secondary multiplier ("Volume Booster")

    disableAGC: true,
    disableNS: true,

    // 5-band EQ, now -24..+24 dB per band

    // Noise gate
    gateEnabled: false,
    gateThreshold: -50,

    mode: "ALPHA",

    // Default ALPHA reset state
    intensity: 10,
    boosterX: 100,
    autoGainMax: true,
    disableAGC: true,
    disableNS: true,
    eq60: -24, eq250: -24, eq1k: 24, eq4k: -24, eq12k: -24,
    gateEnabled: true,
    gateThreshold: -20,
    gateHold: 0.18,
    gateRel: 0.06,
    heavyEnabled: true,

    // Heavy / distortion
    heavyDrive: 100,

    // Echo — driven by "repeats" 0-9. Each step raises both the feedback
    // (how many audible repeats) and the wet mix (how loud those repeats
    // are), capped at safe values so it never runs away into feedback howl.
    echoEnabled: false,
    echoDelay: 250,
    echoRepeats: 6,        // 0-9
    echoFeedback: 0,       // derived, kept for state-sync/back-compat
    echoMix: 0,            // derived, kept for state-sync/back-compat

    // Voice / pitch — widened to +/-24 semitones (2 octaves)
    pitchEnabled: false,
    pitchSemitones: 0,
    voicePreset: "Normal",

    // Soundboard
    sbFxEnabled: false,
    sbVolume: 1,
    sbDuck: true,          // lower the song a little while I'm talking so my voice stays on top
    soundboardEnabled: false,
    soundAutoPlay: false,
    slot1: false, slot2: false, slot3: false, slot4: false,
    slot5: false, slot6: false, slot7: false, slot8: false
  };

  let ctx = null;
  let engines = [];      // one per hooked getUserMedia() call stream
  let testEngine = null; // engine for the local "Test My Mic" loopback

  let sbBuffer = null;        // decoded AudioBuffer for the loaded soundboard clip
  let sbSourceNode = null;    // currently-playing BufferSource (soundboard)
  let recorder = null;
  let recordedChunks = [];

  // ---------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------
  function dbToGain(db) { return Math.pow(10, db / 20); }
  function intensityToGain(v) { return 1 + (v / 10) * 999; } // 0-10 -> 1x..1000x
  function semitonesToRatio(st) { return Math.pow(2, st / 12); }

  function echoParamsFromRepeats(n) {
    const t = Math.max(0, Math.min(9, n)) / 9;
    return {
      feedback: n === 0 ? 0 : Math.min(0.85, 0.15 + t * 0.7),
      mix: n === 0 ? 0 : Math.min(1, 0.1 + t * 0.9)
    };
  }

  function getCtx() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      try { ctx = new AC({ latencyHint: "balanced" }); } catch (_) { ctx = new AC(); }
      ensureGateWorklet(ctx);
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  function makeFilter(c, freq, type) {
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    if (type === "peaking") f.Q.value = 1;
    f.gain.value = 0;
    return f;
  }

  // Waveshaper-based "Heavy Sound" distortion with a bit of sub-bass lift
  function makeHeavy(c) {
    const shaper = c.createWaveShaper();
    shaper.oversample = "2x";
    shaper._setDrive = function (amount) {
      const curve = new Float32Array(1024);
      const k = amount * 180;
      for (let i = 0; i < 1024; i++) {
        const x = (i / 1023) * 2 - 1;
        curve[i] = k === 0 ? x : ((1 + k) * x) / (1 + k * Math.abs(x));
      }
      shaper.curve = curve;
    };
    shaper._setDrive(0);
    const subBass = makeFilter(c, 90, "lowshelf");
    subBass.gain.value = 0;
    shaper.connect(subBass);
    return { input: shaper, output: subBass, shaper, subBass };
  }

  // Granular pitch shifter (ScriptProcessor based, dependency-free)
  function makePitchShifter(c) {
    const node = c.createScriptProcessor(2048, 1, 1);
    const bufSize = 16384;
    const buf = new Float32Array(bufSize);
    let writeIdx = 0;
    const grain = 2048;
    let readA = 0, readB = grain / 2;
    node._ratio = 1;
    function hann(p) { return 0.5 - 0.5 * Math.cos(2 * Math.PI * p); }
    node.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const output = ev.outputBuffer.getChannelData(0);
      const ratio = node._ratio;
      for (let i = 0; i < input.length; i++) {
        buf[writeIdx] = input[i];
        writeIdx = (writeIdx + 1) % bufSize;
        const idxA = Math.floor(readA) % bufSize;
        const idxB = Math.floor(readB) % bufSize;
        const phaseA = (readA % grain) / grain;
        const phaseB = (readB % grain) / grain;
        const wA = hann(phaseA), wB = hann(phaseB);
        const wSum = wA + wB || 1;
        output[i] = (buf[idxA] * wA + buf[idxB] * wB) / wSum;
        readA += ratio; if (readA >= bufSize) readA -= bufSize;
        readB += ratio; if (readB >= bufSize) readB -= bufSize;
      }
    };
    return node;
  }

  // Noise gate. AudioWorklet (128-frame blocks, off the main thread) when available,
  // ScriptProcessor(512) fallback. When the gate is OFF it is wired out of the path completely.
  const GATE_WORKLET = `
class AlphaGate extends AudioWorkletProcessor {
  constructor(){
    super(); this.on=false; this.th=0.01; this.env=0; this.g=1; this.holdLeft=0; this.holdN=Math.round(0.18*sampleRate);
    this.open=false; this.ever=false; this.closedAt=0; this.frame=0; this.flaps=0; this.flapWin=Math.round(0.12*sampleRate);
    this.ca=1-Math.exp(-1/(0.002*sampleRate)); this.cr=1-Math.exp(-1/(0.06*sampleRate));
    this.port.onmessage=(e)=>{ const d=e.data; this.on=!!d.on; this.th=d.th; this.holdN=Math.round((d.hold||0)*sampleRate); this.cr=1-Math.exp(-1/(Math.max(0.005,d.rel||0.06)*sampleRate)); };
  }
  process(inputs, outputs){
    const a = inputs[0] && inputs[0][0], b = outputs[0] && outputs[0][0];
    if (!b) return true;
    if (!a) { b.fill(0); return true; }
    if (!this.on) { b.set(a); return true; }
    let env=this.env, g=this.g, hl=this.holdLeft, open=this.open; const th=this.th, ca=this.ca, cr=this.cr, hn=this.holdN, fr=this.frame;
    for (let i=0;i<a.length;i++){
      const s=a[i], m=s<0?-s:s;
      env = m>env ? m : env*0.9995;
      if (env>th) hl=hn; else if (hl>0) hl--;
      const isOpen = (env>th || hl>0);
      if (isOpen && !open) { open=true; if (this.ever && fr+i-this.closedAt < this.flapWin) this.flaps++; }
      else if (!isOpen && open) { open=false; this.ever=true; this.closedAt=fr+i; }
      const t = isOpen ? 1 : 0.05;
      g += (t-g)*(t>g?ca:cr);
      b[i]=s*g;
    }
    this.env=env; this.g=g; this.holdLeft=hl; this.open=open; this.frame=fr+a.length;
    if (this.flaps) { this.port.postMessage({flap:this.flaps}); this.flaps=0; }
    return true;
  }
}
registerProcessor("alpha-gate", AlphaGate);`;
  let gateWorklet = "none"; // none | loading | ready | failed
  function ensureGateWorklet(c) {
    if (gateWorklet !== "none") return;
    if (!c.audioWorklet || !window.Blob || !URL.createObjectURL) { gateWorklet = "failed"; return; }
    gateWorklet = "loading";
    const settle = (st) => { gateWorklet = st; engines.concat(testEngine ? [testEngine] : []).forEach((e) => e.gate && e.gate._apply()); };
    try {
      const url = URL.createObjectURL(new Blob([GATE_WORKLET], { type: "text/javascript" }));
      c.audioWorklet.addModule(url).then(() => settle("ready"), () => settle("failed"));
    } catch (_) { settle("failed"); }
  }
  function makeGateScriptNode(c) {
    const node = c.createScriptProcessor(512, 1, 1);
    node._thresholdDb = -50; node._hold = 0.18; node._rel = 0.06; node._env = 0; node._g = 1; node._hl = 0; node._open = false; node._ever = false; node._closedAt = 0; node._fr = 0;
    node.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const output = ev.outputBuffer.getChannelData(0);
      const sr = c.sampleRate, th = dbToGain(node._thresholdDb), hn = Math.round(node._hold * sr);
      const ca = 1 - Math.exp(-1 / (0.002 * sr)), cr = 1 - Math.exp(-1 / (Math.max(0.005, node._rel) * sr));
      let env = node._env, g = node._g, hl = node._hl;
      for (let i = 0; i < input.length; i++) {
        const s = input[i], m = s < 0 ? -s : s;
        env = m > env ? m : env * 0.9995;
        if (env > th) hl = hn; else if (hl > 0) hl--;
        const isOpen = env > th || hl > 0;
        if (isOpen && !node._open) { node._open = true; if (node._ever && node._fr + i - node._closedAt < 0.12 * sr) autoFlaps++; }
        else if (!isOpen && node._open) { node._open = false; node._ever = true; node._closedAt = node._fr + i; }
        const t = isOpen ? 1 : 0.05;
        g += (t - g) * (t > g ? ca : cr);
        output[i] = s * g;
      }
      node._fr += input.length;
      node._env = env; node._g = g; node._hl = hl;
    };
    return node;
  }
  function makeGateStage(c) {
    const g = { input: c.createGain(), output: c.createGain(), node: null, kind: "none", enabled: false, db: -50 };
    g.input.connect(g.output);
    g._apply = function () {
      let want = "bypass";
      if (g.enabled) {
        if (gateWorklet === "ready") want = "worklet";
        else if (gateWorklet === "failed") want = "script";
      }
      if (want !== "bypass" && want !== g.kind && g.node) { try { g.node.disconnect(); } catch (_) {} g.node = null; }
      if (want === "worklet" && !g.node) {
        try { g.node = new AudioWorkletNode(c, "alpha-gate", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] }); g.node.port.onmessage = (ev) => { if (ev.data && ev.data.flap) autoFlaps += ev.data.flap; }; } catch (_) { want = gateWorklet = "failed"; want = "script"; }
      }
      if (want === "script" && !g.node) g.node = makeGateScriptNode(c);
      if (want !== g.kind) {
        try { g.input.disconnect(); } catch (_) {}
        if (g.node) { try { g.node.disconnect(); } catch (_) {} }
        if (want === "bypass") g.input.connect(g.output);
        else { g.input.connect(g.node); g.node.connect(g.output); }
        g.kind = want;
      }
      const th = dbToGain(g.db);
      if (g.node && want === "worklet") g.node.port.postMessage({ on: true, th, hold: g.hold, rel: g.rel });
      else if (g.node && want === "script") { g.node._thresholdDb = g.db; g.node._hold = g.hold; g.node._rel = g.rel; }
    };
    g.hold = 0.18; g.rel = 0.06;
    g.set = function (enabled, db, hold, rel) { g.enabled = !!enabled; g.db = db; if (hold != null) g.hold = hold; if (rel != null) g.rel = rel; g._apply(); };
    return g;
  }

  // Apply current `state` to one live engine graph
  function applyState(e) {
    if (!e) return;
    const on = state.enabled;
    const t = ctx.currentTime;

    const gainOn = on && !state.autoGainMax;
    e.gainNode.gain.setTargetAtTime(gainOn ? intensityToGain(state.intensity) : 1, t, 0.05);
    e.boosterGain.gain.setTargetAtTime(gainOn ? state.boosterX : 1, t, 0.05);
    if (e.autoComp) {
      e.autoComp.threshold.setTargetAtTime(state.autoGainMax && on ? -30 : -100, t, 0.05);
      e.autoComp.knee.setTargetAtTime(state.autoGainMax && on ? 24 : 0, t, 0.05);
      e.autoComp.ratio.setTargetAtTime(state.autoGainMax && on ? 20 : 1, t, 0.05);
      if (e.autoMakeup) e.autoMakeup.gain.setTargetAtTime(state.autoGainMax && on ? 4 : 1, t, 0.05);
      e.autoComp.attack.setTargetAtTime(0.003, t, 0.01);
      e.autoComp.release.setTargetAtTime(0.12, t, 0.01);
    }

    e.eq60.gain.setTargetAtTime(on ? state.eq60 : 0, t, 0.05);
    e.eq250.gain.setTargetAtTime(on ? state.eq250 : 0, t, 0.05);
    e.eq1k.gain.setTargetAtTime(on ? state.eq1k : 0, t, 0.05);
    e.eq4k.gain.setTargetAtTime(on ? state.eq4k : 0, t, 0.05);
    e.eq12k.gain.setTargetAtTime(on ? state.eq12k : 0, t, 0.05);

    const heavyOn = on && state.heavyEnabled;
    e.heavy.shaper._setDrive(heavyOn ? state.heavyDrive / 100 : 0);
    e.heavy.subBass.gain.setTargetAtTime(heavyOn ? 6 : 0, t, 0.05);

    const pitchOn = on && state.pitchEnabled;
    // The pitch ScriptProcessor adds ~45 ms + main-thread jitter, so it is only wired in while pitch is ON.
    if (pitchOn && !e._pitchLive) { e.pitchIn.connect(e.pitchNode); e.pitchNode.connect(e.pitchWet); e._pitchLive = true; }
    else if (!pitchOn && e._pitchLive) { try { e.pitchIn.disconnect(e.pitchNode); } catch (_) {} try { e.pitchNode.disconnect(); } catch (_) {} e._pitchLive = false; }
    e.pitchNode._ratio = semitonesToRatio(state.pitchSemitones);
    e.pitchDry.gain.setTargetAtTime(pitchOn ? 0 : 1, t, 0.03);
    e.pitchWet.gain.setTargetAtTime(pitchOn ? 1 : 0, t, 0.03);

    const echoOn = on && state.echoEnabled;
    const ep = echoParamsFromRepeats(state.echoRepeats);
    state.echoFeedback = ep.feedback;
    state.echoMix = ep.mix;
    e.echoDelay.delayTime.setTargetAtTime(Math.max(0.01, state.echoDelay / 1000), t, 0.05);
    e.echoFeedback.gain.setTargetAtTime(echoOn ? ep.feedback : 0, t, 0.05);
    e.echoWet.gain.setTargetAtTime(echoOn ? ep.mix : 0, t, 0.05);

    e.gate.set(on && state.gateEnabled, state.gateThreshold, state.gateHold, state.gateRel);

    if (e.sbGain) e.sbGain.gain.setTargetAtTime(state.sbVolume, t, 0.02);
  }

  // Build the full processing graph for one MediaStream, return the engine object
  function buildEngine(stream) {
    const c = getCtx();
    const source = c.createMediaStreamSource(stream);
    const gainNode = c.createGain();
    const boosterGain = c.createGain();
    const autoComp = c.createDynamicsCompressor();
    const autoMakeup = c.createGain();

    const eq60 = makeFilter(c, 60, "lowshelf");
    const eq250 = makeFilter(c, 250, "peaking");
    const eq1k = makeFilter(c, 1000, "peaking");
    const eq4k = makeFilter(c, 4000, "peaking");
    const eq12k = makeFilter(c, 12000, "highshelf");

    const heavy = makeHeavy(c);

    const pitchIn = c.createGain();
    const pitchDry = c.createGain();
    const pitchWet = c.createGain();
    const pitchOut = c.createGain();
    const pitchNode = makePitchShifter(c);
    pitchIn.connect(pitchDry);
    pitchDry.connect(pitchOut);
    pitchWet.connect(pitchOut);

    const echoIn = c.createGain();
    const echoOut = c.createGain();
    const echoDelay = c.createDelay(2);
    const echoFeedback = c.createGain();
    const echoWet = c.createGain();
    echoIn.connect(echoOut);          // dry path
    echoIn.connect(echoDelay);
    echoDelay.connect(echoFeedback);
    echoFeedback.connect(echoDelay);  // feedback loop = repeats
    echoDelay.connect(echoWet);
    echoWet.connect(echoOut);

    const gate = makeGateStage(c);
    const analyser = c.createAnalyser();
    analyser.fftSize = 512;

    const dest = c.createMediaStreamDestination();

    // Final mix bus: mic chain + song meet here, then a limiter (only active while a song plays)
    // so the sum can never hard-clip. The song file is mastered at full scale, so without this
    // the voice and the song fight each other and both come out thin / distorted on the far side.
    const mix = c.createGain();
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = 0; limiter.knee.value = 0; limiter.ratio.value = 1;
    limiter.attack.value = 0.002; limiter.release.value = 0.12;
    const sbDuck = c.createGain();       // song level follows my voice (ducking)
    const voiceAn = c.createAnalyser();  // raw mic tap, used only to detect "I'm talking"
    voiceAn.fftSize = 1024;

    // Soundboard mixing point — volume node, routed dynamically at play()
    // time to either the EQ input (FX applied) or straight to dest (dry).
    const sbGain = c.createGain();
    sbGain.gain.value = state.sbVolume;

    // Main mic chain: source -> gain -> booster -> EQ -> heavy -> pitch -> echo -> gate -> analyser -> dest
    source.connect(gainNode);
    source.connect(voiceAn);
    gainNode.connect(boosterGain);
    boosterGain.connect(autoComp);
    autoComp.connect(autoMakeup);
    autoMakeup.connect(eq60);
    eq60.connect(eq250);
    eq250.connect(eq1k);
    eq1k.connect(eq4k);
    eq4k.connect(eq12k);
    eq12k.connect(heavy.input);
    heavy.output.connect(pitchIn);
    pitchOut.connect(echoIn);
    echoOut.connect(gate.input);
    gate.output.connect(analyser);
    analyser.connect(mix);
    mix.connect(limiter);
    limiter.connect(dest);
    sbGain.connect(sbDuck);   // song path: sbGain -> sbDuck -> (mix | EQ chain), routed in playSoundboard()

    const engine = {
      source, gainNode, boosterGain, autoComp, autoMakeup,
      eq60, eq250, eq1k, eq4k, eq12k,
      heavy,
      pitchIn, pitchDry, pitchWet, pitchOut, pitchNode,
      echoIn, echoOut, echoDelay, echoFeedback, echoWet,
      gate, analyser, dest,
      mix, limiter, sbDuck, voiceAn,
      sbGain,
      sourceStream: stream
    };
    applyState(engine);
    return engine;
  }

  // ---------------------------------------------------------------------
  // Stutter protection: keep the audio clock running, re-acquire a lost mic, one-tap auto fix
  // ---------------------------------------------------------------------
  let lastAudioConstraints = true;
  let autoFixedOnce = false;
  function allEngines() { return engines.concat(testEngine ? [testEngine] : []); }
  function estimateMs() {
    if (!ctx) return null;
    let ms = (ctx.baseLatency || 0) * 1000 + 12; // + 2x DynamicsCompressor look-ahead (auto-gain + limiter)
    const e = engines[engines.length - 1] || testEngine;
    if (e) {
      if (e.gate && e.gate.kind === "worklet") ms += (128 / ctx.sampleRate) * 1000;
      else if (e.gate && e.gate.kind === "script") ms += (1024 / ctx.sampleRate) * 1000;
      if (e._pitchLive) ms += (4096 / ctx.sampleRate) * 1000;
    }
    return Math.round(ms * 10) / 10;
  }
  let autoOn = true, autoLevel = 0, autoTuned = 0, autoFlaps = 0, underruns = 0, lastWall = 0, lastCt = 0, meterEnabled = true;
  function postLatency() {
    const ms = estimateMs();
    if (ms != null) window.postMessage({ type: TAG + "_LATENCY", ms, auto: autoOn, level: autoLevel, tuned: autoTuned }, "*");
  }
  // Runs every 2 s: watches for the gate chopping speech and for the audio clock falling behind,
  // and quietly retunes the engine. No button needed.
  function autoTick() {
    if (!autoOn || !allEngines().length) { lastWall = 0; return; }
    if (autoFlaps >= 3) {
      state.gateThreshold = Math.max(-60, state.gateThreshold - 6);
      state.gateHold = Math.min(0.6, (state.gateHold || 0.18) + 0.1);
      autoTuned++;
      allEngines().forEach(applyState);
      window.postMessage({ type: TAG + "_STATE_SYNC", value: state }, "*");
    }
    autoFlaps = 0;
    if (ctx && ctx.state === "running") {
      const now = performance.now();
      if (lastWall) {
        const dw = (now - lastWall) / 1000, dc = ctx.currentTime - lastCt;
        if (dw > 1 && dc / dw < 0.92) underruns++; else if (underruns > 0 && Math.random() < 0.0) underruns--;
      }
      lastWall = now; lastCt = ctx.currentTime;
    } else lastWall = 0;
    if (underruns >= 2 && autoLevel < 2) {
      autoLevel++; underruns = 0; autoTuned++;
      allEngines().forEach((e) => { try { e.heavy.shaper.oversample = "none"; } catch (_) {} });
      if (autoLevel >= 2) meterEnabled = false; // free the main thread: stop the VU meter
    }
  }
  function micAlive(e) { const t = e.sourceStream && e.sourceStream.getAudioTracks(); return !!(t && t.length && t.some((x) => x.readyState === "live")); }
  function watchTracks(e, stream) {
    stream.getAudioTracks().forEach((tr) => tr.addEventListener("ended", () => reacquire(e, 0)));
  }
  function reacquire(e, n) {
    if (allEngines().indexOf(e) < 0) return;
    if (e.dest.stream.getAudioTracks().every((t) => t.readyState === "ended")) return; // the call itself ended
    if (micAlive(e)) return;
    if (n >= 4) { window.postMessage({ type: TAG + "_ERROR", message: "Mic was lost - tap Stutter Auto Fix or rejoin" }, "*"); return; }
    setTimeout(() => {
      if (micAlive(e)) return;
      origGUM({ audio: lastAudioConstraints }).then((ns) => {
        const c = getCtx();
        try { e.source.disconnect(); } catch (_) {}
        e.source = c.createMediaStreamSource(ns);
        e.source.connect(e.gainNode);
        if (e.voiceAn) e.source.connect(e.voiceAn);
        e.sourceStream = ns;
        watchTracks(e, ns);
        window.postMessage({ type: TAG + "_HOOKED" }, "*");
      }).catch(() => reacquire(e, n + 1));
    }, 350 * (n + 1));
  }
  function stutterFix(manual) {
    const did = [];
    if (state.gateThreshold > -45) { state.gateThreshold = -45; did.push("gate"); }
    state.gateHold = 0.3; state.gateRel = 0.08;
    allEngines().forEach((e) => {
      try { if (e.heavy.shaper.oversample !== "none") { e.heavy.shaper.oversample = "none"; did.push("oversample"); } } catch (_) {}
      applyState(e);
      if (!micAlive(e)) { reacquire(e, 0); did.push("mic"); }
    });
    if (ctx && ctx.state !== "running") { ctx.resume().catch(() => {}); did.push("audio"); }
    window.postMessage({ type: TAG + "_STATE_SYNC", value: state }, "*");
    window.postMessage({ type: TAG + "_FIX_DONE", ms: estimateMs(), manual: !!manual, did }, "*");
  }
  function keepAlive() { if (ctx && ctx.state !== "running") ctx.resume().catch(() => {}); }
  setInterval(() => { keepAlive(); try { autoTick(); } catch (_) {} if (engines.length || testEngine) postLatency(); }, 2000);
  document.addEventListener("visibilitychange", keepAlive);
  window.addEventListener("pageshow", keepAlive);

  // ---------------------------------------------------------------------
  // Connection monitor: tells you whether a cut-out is the network (ping / packet loss) or not,
  // and asks the browser to send the mic audio at high priority.
  // ---------------------------------------------------------------------
  const pcs = new Set();
  const taggedSenders = new WeakSet();
  try {
    const NativePC = window.RTCPeerConnection;
    if (NativePC && !NativePC.__alphaWrapped) {
      const Wrapped = function (...args) {
        const pc = new NativePC(...args);
        pcs.add(pc);
        pc.addEventListener("connectionstatechange", () => { if (pc.connectionState === "closed") pcs.delete(pc); });
        return pc;
      };
      Wrapped.prototype = NativePC.prototype;
      Object.setPrototypeOf(Wrapped, NativePC);
      Wrapped.__alphaWrapped = true;
      window.RTCPeerConnection = Wrapped;
    }
  } catch (_) {}
  async function netTick() {
    let best = null;
    for (const pc of Array.from(pcs)) {
      if (pc.connectionState !== "connected") continue;
      try {
        pc.getSenders().forEach((snd) => {
          if (!snd.track || snd.track.kind !== "audio" || taggedSenders.has(snd)) return;
          taggedSenders.add(snd);
          try {
            const p = snd.getParameters();
            if (p.encodings && p.encodings.length) {
              p.encodings[0].priority = "high";
              p.encodings[0].networkPriority = "high";
              snd.setParameters(p).catch(() => {});
            }
          } catch (_) {}
        });
        const stats = await pc.getStats();
        stats.forEach((r) => {
          if (r.type === "remote-inbound-rtp" && (r.kind === "audio" || r.mediaType === "audio")) {
            best = { rtt: Math.round((r.roundTripTime || 0) * 1000), loss: Math.round((r.fractionLost || 0) * 1000) / 10, jitter: Math.round((r.jitter || 0) * 1000) };
          }
        });
      } catch (_) {}
    }
    if (best) {
      const q = (best.rtt > 250 || best.loss > 8) ? "bad" : (best.rtt > 150 || best.loss > 3) ? "weak" : "good";
      window.postMessage({ type: TAG + "_NET", rtt: best.rtt, loss: best.loss, jitter: best.jitter, q }, "*");
    }
  }
  setInterval(() => { netTick().catch(() => {}); }, 3000);

  // ---------------------------------------------------------------------
  // Level meter (for the panel VU bar)
  // ---------------------------------------------------------------------
  let meterBuf = null, meterLast = 0, meterSent = -1;
  function meterLoop(ts) {
    if (meterEnabled && ts - meterLast >= 80) {          // ~12 updates/s is plenty for a VU bar
      meterLast = ts;
      const e = engines[engines.length - 1] || testEngine;
      if (e && e.analyser) {
        if (!meterBuf || meterBuf.length !== e.analyser.fftSize) meterBuf = new Uint8Array(e.analyser.fftSize);
        e.analyser.getByteTimeDomainData(meterBuf);
        let sum = 0;
        for (let i = 0; i < meterBuf.length; i++) { const v = (meterBuf[i] - 128) / 128; sum += v * v; }
        const level = Math.min(100, Math.round(Math.sqrt(sum / meterBuf.length) * 260));
        if (level !== meterSent) { meterSent = level; window.postMessage({ type: TAG + "_LEVEL", level }, "*"); }
      }
    }
    requestAnimationFrame(meterLoop);
  }
  requestAnimationFrame(meterLoop);

  // ---------------------------------------------------------------------
  // Hook getUserMedia so every call (Discord/WhatsApp/Instagram Web etc.)
  // is routed through the engine
  // ---------------------------------------------------------------------
  const origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = function (constraints) {
    if (!(constraints && constraints.audio)) return origGUM(constraints);
    const patched = Object.assign({}, constraints, {
      audio: Object.assign({}, typeof constraints.audio === "object" ? constraints.audio : {}, {
        autoGainControl: false,
        noiseSuppression: false,
        echoCancellation: false,
        latency: { ideal: 0 }
      })
    });
    lastAudioConstraints = patched.audio;
    return origGUM(patched).then((stream) => {
      try {
        const engine = buildEngine(stream);
        engines.push(engine);
        watchTracks(engine, stream);
        if (!autoFixedOnce) { autoFixedOnce = true; setTimeout(() => stutterFix(false), 600); }
        const outStream = engine.dest.stream;
        stream.getVideoTracks().forEach((vt) => outStream.addTrack(vt));
        window.postMessage({ type: TAG + "_HOOKED" }, "*");
        return outStream;
      } catch (err) {
        window.postMessage({ type: TAG + "_ERROR", message: (err && err.message) || "engine error" }, "*");
        return stream;
      }
    });
  };

  // ---------------------------------------------------------------------
  // Local mic test loopback
  // ---------------------------------------------------------------------
  function stopTest() {
    if (testEngine) {
      testEngine.sourceStream.getTracks().forEach((t) => t.stop());
      if (testEngine.audioEl) { testEngine.audioEl.pause(); testEngine.audioEl.srcObject = null; }
      testEngine = null;
    }
  }
  function startTest() {
    stopTest();
    origGUM({ audio: { autoGainControl: false, noiseSuppression: false, echoCancellation: false } })
      .then((stream) => {
        testEngine = buildEngine(stream);
        watchTracks(testEngine, stream);
        const audioEl = new Audio();
        audioEl.srcObject = testEngine.dest.stream;
        audioEl.autoplay = true;
        testEngine.audioEl = audioEl;
      })
      .catch(() => window.postMessage({ type: TAG + "_ERROR", message: "Mic permission denied" }, "*"));
  }

  // ---------------------------------------------------------------------
  // Soundboard — load an audio file, then play it mixed into the live call
  // ---------------------------------------------------------------------
  const sbCache = new Map(); // slot -> decoded AudioBuffer (decode once, play instantly)

  // Stereo -> mono at decode time: half the RAM (an 11-minute song is ~250 MB decoded as stereo),
  // and no phase loss when Discord folds the call audio down to mono anyway.
  function toMono(c, buf) {
    if (!buf || buf.numberOfChannels < 2) return buf;
    try {
      const out = c.createBuffer(1, buf.length, buf.sampleRate);
      const o = out.getChannelData(0), a = buf.getChannelData(0), b = buf.getChannelData(1);
      for (let i = 0; i < o.length; i++) o[i] = (a[i] + b[i]) * 0.5;
      return out;
    } catch (_) { return buf; }
  }

  function setLimiter(e, on) {
    if (!e || !e.limiter || !ctx) return;
    const t = ctx.currentTime;
    e.limiter.threshold.setTargetAtTime(on ? -0.5 : 0, t, 0.02);
    e.limiter.ratio.setTargetAtTime(on ? 20 : 1, t, 0.02);
  }

  // Song ducking: while I'm talking the song sits at ~50 % so my voice is never buried; it eases
  // back up (~0.7 s) when I stop. Voice detection reads the RAW mic, so the song can't duck itself.
  let duckBuf = null;
  function duckTick() {
    const e = engines[engines.length - 1] || testEngine;
    if (!e || !e.voiceAn || !e.sbDuck || !ctx) return;
    const want = !!(sbSourceNode && state.sbDuck);
    let talking = false;
    if (want) {
      if (!duckBuf || duckBuf.length !== e.voiceAn.fftSize) duckBuf = new Float32Array(e.voiceAn.fftSize);
      e.voiceAn.getFloatTimeDomainData(duckBuf);
      let sum = 0;
      for (let i = 0; i < duckBuf.length; i++) sum += duckBuf[i] * duckBuf[i];
      const rms = Math.sqrt(sum / duckBuf.length);
      const now = performance.now();
      if (rms > 0.02) e._voiceUntil = now + 350;   // ~ -34 dBFS, with a 350 ms hold
      talking = now < (e._voiceUntil || 0);
    }
    const target = talking ? 0.5 : 1;
    if (target !== e._duckTarget) {
      e._duckTarget = target;
      e.sbDuck.gain.setTargetAtTime(target, ctx.currentTime, target < 1 ? 0.05 : 0.25);
    }
  }
  setInterval(() => { try { duckTick(); } catch (_) {} }, 40);

  function loadSoundboard(arrayBuffer, slot, preload) {
    const c = getCtx();
    c.decodeAudioData(arrayBuffer.slice(0)).then((raw) => {
      const buf = toMono(c, raw);
      if (slot) sbCache.set(slot, buf);
      if (preload) { window.postMessage({ type: TAG + "_SB_PRELOADED", slot }, "*"); return; }
      sbBuffer = buf;
      window.postMessage({ type: TAG + "_SB_LOADED", duration: buf.duration, slot }, "*");
    }).catch((err) => {
      if (preload) return;
      window.postMessage({ type: TAG + "_ERROR", message: "Couldn't decode sound file: " + (err && err.message) }, "*");
    });
  }
  function useSoundboardSlot(slot) {
    const buf = sbCache.get(slot);
    if (!buf) return false;
    sbBuffer = buf;
    window.postMessage({ type: TAG + "_SB_LOADED", duration: buf.duration, slot }, "*");
    return true;
  }

  function stopSoundboard() {
    if (sbSourceNode) {
      try { sbSourceNode.stop(); } catch (_) {}
      sbSourceNode = null;
    }
    allEngines().forEach((e) => setLimiter(e, false));
  }

  function playSoundboard() {
    const engine = engines[engines.length - 1] || testEngine;
    if (!state.soundboardEnabled) return;
    if (!sbBuffer) {
      window.postMessage({ type: TAG + "_ERROR", message: "No sound loaded" }, "*");
      return;
    }
    stopSoundboard();
    const c = getCtx();
    const src = c.createBufferSource();
    src.buffer = sbBuffer;

    if (!engine) {
      // Independent player: it still works when the ALPHA mic engine is OFF / no call is active.
      src.connect(c.destination);
    } else {
      try { engine.sbDuck.disconnect(); } catch (_) {}
      src.connect(engine.sbGain);
      engine.sbDuck.connect(state.sbFxEnabled ? engine.eq60 : engine.mix);
      engine._duckTarget = 1; engine.sbDuck.gain.setValueAtTime(1, c.currentTime);
      setLimiter(engine, true);
    }
    src.onended = () => {
      // Only react if THIS source is still the current one (tapping another pad stops the old one
      // later and must not wipe the new one's state).
      if (sbSourceNode !== src) return;
      sbSourceNode = null;
      allEngines().forEach((e) => setLimiter(e, false));
      window.postMessage({ type: TAG + "_SB_ENDED" }, "*");
    };
    src.start(0);
    sbSourceNode = src;
    window.postMessage({ type: TAG + "_SB_PLAYING" }, "*");
  }

  // ---------------------------------------------------------------------
  // Recorder — captures exactly what's being sent out on the active call
  // ---------------------------------------------------------------------
  function startRecording() {
    const engine = engines[engines.length - 1] || testEngine;
    if (!engine) {
      window.postMessage({ type: TAG + "_ERROR", message: "Join/start a call (or Test My Mic) before recording" }, "*");
      return;
    }
    try {
      recordedChunks = [];
      const audioOnly = new MediaStream(engine.dest.stream.getAudioTracks());
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : (MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "");
      recorder = mime ? new MediaRecorder(audioOnly, { mimeType: mime }) : new MediaRecorder(audioOnly);
      recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size) recordedChunks.push(ev.data); };
      recorder.onstop = () => {
        const blob = new Blob(recordedChunks, { type: "audio/webm" });
        window.postMessage({ type: TAG + "_REC_DONE", blob }, "*");
      };
      recorder.start(250);
      window.postMessage({ type: TAG + "_REC_STARTED" }, "*");
    } catch (err) {
      window.postMessage({ type: TAG + "_ERROR", message: "Recorder failed: " + (err && err.message) }, "*");
    }
  }
  function stopRecording() {
    if (recorder && recorder.state !== "inactive") recorder.stop();
  }

  // ---------------------------------------------------------------------
  // Message bridge (content script <-> page engine)
  // ---------------------------------------------------------------------
  const MODE_PRESETS = {
    ALPHA: {
      enabled: true,
      intensity: 10, boosterX: 100, autoGainMax: true, disableAGC: true, disableNS: true,
      eq60: -24, eq250: -24, eq1k: 24, eq4k: -24, eq12k: -24,
      gateEnabled: true, gateThreshold: -20,
      heavyEnabled: true, heavyDrive: 100,
      echoEnabled: false, echoRepeats: 6, echoDelay: 250,
      pitchEnabled: false, pitchSemitones: 0, voicePreset: "Normal",
      soundboardEnabled: false, soundAutoPlay: false, sbFxEnabled: false, sbVolume: 1,
      slot1: false, slot2: false, slot3: false, slot4: false,
      slot5: false, slot6: false, slot7: false, slot8: false
    },
    GOD:   { intensity: 8, boosterX: 10, eq60: -2, eq250: 1, eq1k: 4, eq4k: 5, eq12k: 3, gateEnabled: true, gateThreshold: -48, heavyEnabled: true, heavyDrive: 35 },
    BEAST: { intensity: 10, boosterX: 25, eq60: -1, eq250: 2, eq1k: 5, eq4k: 7, eq12k: 4, gateEnabled: true, gateThreshold: -55, heavyEnabled: true, heavyDrive: 65 },
    LORD:  { intensity: 10, boosterX: 100, eq60: 0, eq250: 3, eq1k: 7, eq4k: 9, eq12k: 6, gateEnabled: true, gateThreshold: -60, heavyEnabled: true, heavyDrive: 90, autoGainMax: true }
  };

  const VOICE_PRESETS = {
    Normal: { pitchEnabled: false, pitchSemitones: 0 },
    Male: { pitchEnabled: true, pitchSemitones: -6 },
    Deep: { pitchEnabled: true, pitchSemitones: -9 },
    Female: { pitchEnabled: true, pitchSemitones: 7 },
    Baby: { pitchEnabled: true, pitchSemitones: 9 },
    Chipmunk: { pitchEnabled: true, pitchSemitones: 12 },
    Robot: { pitchEnabled: true, pitchSemitones: -12, heavyEnabled: true, heavyDrive: 75 }
  };

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data) return;
    const msg = ev.data;

    if (msg.type === TAG + "_SET_STATE") {
      state = Object.assign({}, state, msg.value);
      engines.forEach(applyState);
      if (testEngine) applyState(testEngine);

    } else if (msg.type === TAG + "_APPLY_MODE") {
      const preset = MODE_PRESETS[msg.name];
      if (preset) {
        state = Object.assign({}, state, preset, { mode: msg.name });
        engines.forEach(applyState);
        if (testEngine) applyState(testEngine);
        window.postMessage({ type: TAG + "_STATE_SYNC", value: state }, "*");
      }

    } else if (msg.type === TAG + "_APPLY_VOICE") {
      const preset = VOICE_PRESETS[msg.name];
      if (preset) {
        state = Object.assign({}, state, preset, { voicePreset: msg.name });
        engines.forEach(applyState);
        if (testEngine) applyState(testEngine);
        window.postMessage({ type: TAG + "_STATE_SYNC", value: state }, "*");
      }

    } else if (msg.type === TAG + "_GET_STATE") {
      window.postMessage({ type: TAG + "_STATE_SYNC", value: state }, "*");

    } else if (msg.type === TAG + "_PING") {
      window.postMessage({ type: TAG + "_PONG", hooked: engines.length > 0 }, "*");

    } else if (msg.type === TAG + "_STUTTER_FIX") {
      autoLevel = 0; underruns = 0; meterEnabled = true;
      stutterFix(true);
    } else if (msg.type === TAG + "_AUTO") {
      autoOn = !!msg.on; autoFlaps = 0; underruns = 0; lastWall = 0;
      postLatency();

    } else if (msg.type === TAG + "_START_TEST") {
      startTest();
    } else if (msg.type === TAG + "_STOP_TEST") {
      stopTest();

    } else if (msg.type === TAG + "_SB_LOAD") {
      loadSoundboard(msg.buffer, msg.slot, msg.preload);
    } else if (msg.type === TAG + "_SB_USE") {
      if (!useSoundboardSlot(msg.slot)) window.postMessage({ type: TAG + "_SB_MISS", slot: msg.slot }, "*");
    } else if (msg.type === TAG + "_SB_PLAY") {
      playSoundboard();
    } else if (msg.type === TAG + "_SB_STOP") {
      stopSoundboard();

    } else if (msg.type === TAG + "_REC_START") {
      startRecording();
    } else if (msg.type === TAG + "_REC_STOP") {
      stopRecording();
    }
  });
})();
