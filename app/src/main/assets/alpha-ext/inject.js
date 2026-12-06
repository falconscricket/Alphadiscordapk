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
    disableNS: false,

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
      try { ctx = new AC({ latencyHint: "interactive" }); } catch (_) { ctx = new AC(); }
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
  constructor(){ super(); this.on=false; this.th=0.1; this.env=0; this.port.onmessage=(e)=>{ this.on=!!e.data.on; this.th=e.data.th; }; }
  process(inputs, outputs){
    const a = inputs[0] && inputs[0][0], b = outputs[0] && outputs[0][0];
    if (!b) return true;
    if (!a) { b.fill(0); return true; }
    if (!this.on) { b.set(a); return true; }
    let env = this.env; const th = this.th;
    for (let i = 0; i < a.length; i++) { const s = a[i]; const m = s < 0 ? -s : s; env = m > env ? m : env * 0.995; b[i] = env > th ? s : s * 0.05; }
    this.env = env; return true;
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
    node._gateEnabled = true; node._thresholdDb = -50; node._envelope = 0;
    node.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const output = ev.outputBuffer.getChannelData(0);
      const thresh = dbToGain(node._thresholdDb);
      for (let i = 0; i < input.length; i++) {
        const s = input[i];
        node._envelope = Math.max(Math.abs(s), node._envelope * 0.995);
        output[i] = node._envelope > thresh ? s : s * 0.05;
      }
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
        try { g.node = new AudioWorkletNode(c, "alpha-gate", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] }); } catch (_) { want = gateWorklet = "failed"; want = "script"; }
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
      if (g.node && want === "worklet") g.node.port.postMessage({ on: true, th });
      else if (g.node && want === "script") { g.node._gateEnabled = true; g.node._thresholdDb = g.db; }
    };
    g.set = function (enabled, db) { g.enabled = !!enabled; g.db = db; g._apply(); };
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

    e.gate.set(on && state.gateEnabled, state.gateThreshold);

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

    // Soundboard mixing point — volume node, routed dynamically at play()
    // time to either the EQ input (FX applied) or straight to dest (dry).
    const sbGain = c.createGain();
    sbGain.gain.value = state.sbVolume;

    // Main mic chain: source -> gain -> booster -> EQ -> heavy -> pitch -> echo -> gate -> analyser -> dest
    source.connect(gainNode);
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
    analyser.connect(dest);

    const engine = {
      source, gainNode, boosterGain, autoComp, autoMakeup,
      eq60, eq250, eq1k, eq4k, eq12k,
      heavy,
      pitchIn, pitchDry, pitchWet, pitchOut, pitchNode,
      echoIn, echoOut, echoDelay, echoFeedback, echoWet,
      gate, analyser, dest,
      sbGain,
      sourceStream: stream
    };
    applyState(engine);
    return engine;
  }

  // ---------------------------------------------------------------------
  // Level meter (for the panel VU bar)
  // ---------------------------------------------------------------------
  let meterBuf = null, meterLast = 0, meterSent = -1;
  function meterLoop(ts) {
    if (ts - meterLast >= 80) {          // ~12 updates/s is plenty for a VU bar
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
        autoGainControl: !state.disableAGC,
        noiseSuppression: !state.disableNS,
        latency: { ideal: 0 }
      })
    });
    return origGUM(patched).then((stream) => {
      try {
        const engine = buildEngine(stream);
        engines.push(engine);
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
    origGUM({ audio: { autoGainControl: !state.disableAGC, noiseSuppression: !state.disableNS } })
      .then((stream) => {
        testEngine = buildEngine(stream);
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
  function loadSoundboard(arrayBuffer, slot, preload) {
    const c = getCtx();
    c.decodeAudioData(arrayBuffer.slice(0)).then((buf) => {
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
      try { engine.sbGain.disconnect(); } catch (_) {}
      src.connect(engine.sbGain);
      if (state.sbFxEnabled) engine.sbGain.connect(engine.eq60);
      else engine.sbGain.connect(engine.dest);
    }
    src.onended = () => {
      sbSourceNode = null;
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
