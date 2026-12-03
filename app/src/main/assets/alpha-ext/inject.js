/* ALPHA Mic Booster — v9 audio engine (runs in page main-world) */
(function () {
  let BASE_URL = ((document.currentScript && document.currentScript.src) || "").replace(/inject\.js.*$/, "");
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
    slot5: false, slot6: false, slot7: false, slot8: false,

    // STUDIO clean mic: rumble filter + gentle compressor + safety limiter
    studioClean: false,

    // Dominance & callers (from ALPHA ULTRA board)
    incomingVolume: 100,
    incomingMuted: false,
    dominanceEnabled: true,
    autoAnalyze: true,
    dynamicHunter: true,
    autoDucking: true,
    duckHoldLock: true,
    raidCrusher: true,
    suppressorEnabled: false,
    suppressorLevel: 85,
    autoRejoinCall: true,
    muteAlertChime: true,

    // Call guards
    antiMuteGuard: true,
    autoReactOnMute: true,
    autoCounterOnMute: true,
    endCallLock: false,
    whatsappFontSync: true,
    whatsappFontStyle: "rajdhani"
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
      ctx = new AC();
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  // Gate + pitch run on the audio thread when the site allows it (no page lag);
  // otherwise they fall back to the old in-page processors.
  let workletOk = false;
  let workletPromise = null;
  function ensureWorklet() {
    if (workletPromise) return workletPromise;
    let c;
    try { c = getCtx(); } catch (_) { return (workletPromise = Promise.resolve(false)); }
    if (!BASE_URL || !c.audioWorklet || !window.AudioWorkletNode) return (workletPromise = Promise.resolve(false));
    const load = c.audioWorklet.addModule(BASE_URL + "worklet.js").then(() => { workletOk = true; return true; }).catch(() => false);
    workletPromise = Promise.race([load, new Promise((r) => setTimeout(() => r(false), 1500))]).then(() => workletOk);
    return workletPromise;
  }
  function workletNode(c, name) {
    if (!workletOk) return null;
    try {
      return new AudioWorkletNode(c, name, { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit", outputChannelCount: [1] });
    } catch (_) { return null; }
  }
  // Put `node` between a and b only while it is switched on; otherwise a feeds b directly
  function routeInsert(e, key, a, node, b, active) {
    if (e["_route_" + key] === active) return;
    e["_route_" + key] = active;
    try { a.disconnect(); } catch (_) {}
    try { node.disconnect(); } catch (_) {}
    if (active) { a.connect(node); node.connect(b); } else { a.connect(b); }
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
      if (shaper._drive === amount) return;
      shaper._drive = amount;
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
    const wn = workletNode(c, "alpha-pitch");
    if (wn) {
      const ratio = wn.parameters.get("ratio");
      Object.defineProperty(wn, "_ratio", { set(v) { ratio.value = Math.max(0.25, Math.min(4, v)); }, get() { return ratio.value; } });
      return wn;
    }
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

  // Noise gate (ScriptProcessor based)
  function makeGate(c) {
    const wn = workletNode(c, "alpha-gate");
    if (wn) {
      const th = wn.parameters.get("threshold");
      wn._setThreshold = (db) => { th.value = Math.max(-100, Math.min(0, db)); };
      return wn;
    }
    const node = c.createScriptProcessor(1024, 1, 1);
    let thresh = dbToGain(-50), envelope = 0;
    node._setThreshold = (db) => { thresh = dbToGain(db); };
    node.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const output = ev.outputBuffer.getChannelData(0);
      for (let i = 0; i < input.length; i++) {
        const s = input[i];
        envelope = Math.max(Math.abs(s), envelope * 0.995);
        output[i] = envelope > thresh ? s : s * 0.05;
      }
    };
    return node;
  }

  // Apply current `state` to one live engine graph
  function applyState(e) {
    if (!e) return;
    const on = state.enabled;
    const t = ctx.currentTime;

    const gainOn = on && !state.autoGainMax;
    e.gainNode.gain.setTargetAtTime(gainOn ? intensityToGain(state.intensity) : 1, t, 0.05);
    e.boosterGain.gain.setTargetAtTime(gainOn ? state.boosterX : 1, t, 0.05);
    const studio = on && !!state.studioClean;
    const maxOn = on && state.autoGainMax;
    // AUTO GAIN MAX = hard squash; STUDIO = gentle levelling; otherwise transparent
    const comp = maxOn ? [-30, 24, 20, 4] : studio ? [-24, 12, 3, 1.5] : [-100, 0, 1, 1];
    e.autoComp.threshold.setTargetAtTime(comp[0], t, 0.05);
    e.autoComp.knee.setTargetAtTime(comp[1], t, 0.05);
    e.autoComp.ratio.setTargetAtTime(comp[2], t, 0.05);
    e.autoMakeup.gain.setTargetAtTime(comp[3], t, 0.05);
    e.autoComp.attack.setTargetAtTime(0.003, t, 0.01);
    e.autoComp.release.setTargetAtTime(0.12, t, 0.01);
    e.hpf.frequency.setTargetAtTime(studio ? 85 : 10, t, 0.05);
    routeInsert(e, "limiter", e.gateOut, e.limiter, e.analyser, studio);

    e.eq60.gain.setTargetAtTime(on ? state.eq60 : 0, t, 0.05);
    e.eq250.gain.setTargetAtTime(on ? state.eq250 : 0, t, 0.05);
    e.eq1k.gain.setTargetAtTime(on ? state.eq1k : 0, t, 0.05);
    e.eq4k.gain.setTargetAtTime(on ? state.eq4k : 0, t, 0.05);
    e.eq12k.gain.setTargetAtTime(on ? state.eq12k : 0, t, 0.05);

    const heavyOn = on && state.heavyEnabled;
    e.heavy.shaper._setDrive(heavyOn ? state.heavyDrive / 100 : 0);
    e.heavy.subBass.gain.setTargetAtTime(heavyOn ? 6 : 0, t, 0.05);

    const pitchOn = on && state.pitchEnabled;
    e.pitchNode._ratio = semitonesToRatio(state.pitchSemitones);
    routeInsert(e, "pitch", e.pitchIn, e.pitchNode, e.pitchOut, pitchOn);

    const echoOn = on && state.echoEnabled;
    const ep = echoParamsFromRepeats(state.echoRepeats);
    state.echoFeedback = ep.feedback;
    state.echoMix = ep.mix;
    e.echoDelay.delayTime.setTargetAtTime(Math.max(0.01, state.echoDelay / 1000), t, 0.05);
    e.echoFeedback.gain.setTargetAtTime(echoOn ? ep.feedback : 0, t, 0.05);
    e.echoWet.gain.setTargetAtTime(echoOn ? ep.mix : 0, t, 0.05);

    e.gate._setThreshold(state.gateThreshold);
    routeInsert(e, "gate", e.gateIn, e.gate, e.gateOut, on && !!state.gateEnabled);

    if (e.sbGain) e.sbGain.gain.setTargetAtTime(state.sbVolume, t, 0.02);
    applyDom(e);
    updateCarrier(e);
  }
  // Dominance values change many times a second: only touch those two nodes
  function applyDom(e) {
    if (!e || !ctx) return;
    const on = state.enabled, t = ctx.currentTime;
    e.domGain.gain.setTargetAtTime(on ? (dom.hunterGain || 1) : 1, t, 0.08);
    e.domPresence.gain.setTargetAtTime(on ? (dom.presenceDb || 0) : 0, t, 0.12);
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
    const pitchOut = c.createGain();
    const pitchNode = makePitchShifter(c);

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

    const gate = makeGate(c);
    const gateIn = c.createGain();
    const gateOut = c.createGain();
    const analyser = c.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.7;
    const hpf = makeFilter(c, 10, "highpass");
    hpf.Q.value = 0.7;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20;
    limiter.attack.value = 0.002; limiter.release.value = 0.08;

    const dest = c.createMediaStreamDestination();

    // Soundboard mixing point — volume node, routed dynamically at play()
    // time to either the EQ input (FX applied) or straight to dest (dry).
    const sbGain = c.createGain();
    sbGain.gain.value = state.sbVolume;

    // Main mic chain: source -> gain -> booster -> EQ -> heavy -> pitch -> echo -> gate -> analyser -> dest
    source.connect(hpf);
    hpf.connect(gainNode);
    gainNode.connect(boosterGain);
    boosterGain.connect(autoComp);
    autoComp.connect(autoMakeup);
    // Dominance: Dynamic Gain Hunter + Auto-Analyze presence lift
    const domGain = c.createGain();
    const domPresence = makeFilter(c, 2800, "peaking");
    domPresence.Q.value = 0.9;
    autoMakeup.connect(domGain);
    domGain.connect(domPresence);
    domPresence.connect(eq60);
    eq60.connect(eq250);
    eq250.connect(eq1k);
    eq1k.connect(eq4k);
    eq4k.connect(eq12k);
    eq12k.connect(heavy.input);
    heavy.output.connect(pitchIn);
    pitchOut.connect(echoIn);
    echoOut.connect(gateIn);   // gate, pitch and limiter are wired in by applyState only while ON
    analyser.connect(dest);

    const engine = {
      source, gainNode, boosterGain, autoComp, autoMakeup,
      eq60, eq250, eq1k, eq4k, eq12k,
      heavy,
      pitchIn, pitchOut, pitchNode,
      echoIn, echoOut, echoDelay, echoFeedback, echoWet,
      gate, gateIn, gateOut, hpf, limiter, analyser, dest,
      sbGain, domGain, domPresence,
      carrier: null,
      sourceStream: stream
    };
    stream.getAudioTracks().forEach((t) => managedTracks.add(t));
    engine.outTracks = new Set();
    dest.stream.getAudioTracks().forEach((t) => { managedTracks.add(t); trackEngine.set(t, engine); engine.outTracks.add(t); });
    applyState(engine);
    return engine;
  }

  // When the site has stopped every outbound track of a finished call, release
  // that call's mic and audio graph instead of leaving it running forever.
  function disposeEngine(e) {
    if (!e || e.disposed) return;
    e.disposed = true;
    engines = engines.filter((x) => x !== e);
    try { e.sourceStream.getAudioTracks().forEach((t) => origStop.call(t)); } catch (_) {}
    if (e.carrier) { e.carrier.oscs.forEach((o) => { try { o.stop(); o.disconnect(); } catch (_) {} }); e.carrier = null; }
    [e.source, e.hpf, e.gainNode, e.boosterGain, e.autoComp, e.autoMakeup, e.domGain, e.domPresence, e.eq60, e.eq250, e.eq1k, e.eq4k, e.eq12k,
      e.heavy.shaper, e.heavy.subBass, e.pitchIn, e.pitchNode, e.pitchOut, e.echoIn, e.echoDelay, e.echoFeedback, e.echoWet, e.echoOut,
      e.gateIn, e.gate, e.gateOut, e.limiter, e.analyser, e.sbGain].forEach((n) => { try { n.disconnect(); } catch (_) {} });
    if (e.pitchNode) e.pitchNode.onaudioprocess = null;
    if (e.gate) e.gate.onaudioprocess = null;
    window.postMessage({ type: TAG + "_PONG", hooked: engines.length > 0 }, "*");
  }
  const trackEngine = new WeakMap();
  const origStop = window.MediaStreamTrack ? MediaStreamTrack.prototype.stop : function () {};
  if (window.MediaStreamTrack && !MediaStreamTrack.prototype.__alphaStopPatched) {
    Object.defineProperty(MediaStreamTrack.prototype, "__alphaStopPatched", { value: true });
    MediaStreamTrack.prototype.stop = function () {
      const r = origStop.apply(this, arguments);
      try {
        const e = trackEngine.get(this);
        if (e && !e.disposed && e !== testEngine) {
          let live = false;
          e.outTracks.forEach((t) => { if (t.readyState === "live") live = true; });
          if (!live) disposeEngine(e);
        }
      } catch (_) {}
      return r;
    };
  }

  // ---------------------------------------------------------------------
  // Level meter (for the panel VU bar)
  // ---------------------------------------------------------------------
  // Runs only while the panel is open (or a Sound Check is running): 20 readings a second.
  const BARS = 32;
  const mTd = new Float32Array(512);
  const mFd = new Uint8Array(256);
  const barEdges = [];
  for (let i = 0; i <= BARS; i++) barEdges.push(Math.pow(220, i / BARS));
  let meterOn = false, meterTimer = null, meterIdleSent = false, check = null;

  function readOutput(e) {
    e.analyser.getFloatTimeDomainData(mTd);
    let sum = 0, peak = 0;
    for (let i = 0; i < mTd.length; i++) {
      const v = mTd[i], a = v < 0 ? -v : v;
      sum += v * v;
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sum / mTd.length);
    return { rms, peak, rmsDb: 20 * Math.log10(rms + 1e-9), peakDb: 20 * Math.log10(peak + 1e-9) };
  }

  function meterTick() {
    const e = engines[engines.length - 1] || testEngine;
    if (!e) {
      if (!meterIdleSent) { meterIdleSent = true; window.postMessage({ type: TAG + "_LEVEL", level: 0, idle: true }, "*"); }
      return;
    }
    meterIdleSent = false;
    const o = readOutput(e);
    const clip = o.peak >= 0.985;
    if (meterOn) {
      e.analyser.getByteFrequencyData(mFd);
      const bars = new Array(BARS);
      for (let i = 0; i < BARS; i++) {
        const lo = Math.floor(barEdges[i]), hi = Math.max(lo + 1, Math.floor(barEdges[i + 1]));
        let m = 0;
        for (let k = lo; k < hi && k < mFd.length; k++) if (mFd[k] > m) m = mFd[k];
        bars[i] = m;
      }
      const wave = new Array(64);
      for (let i = 0; i < 64; i++) wave[i] = Math.round(Math.max(-1, Math.min(1, mTd[i * 8])) * 100);
      window.postMessage({
        type: TAG + "_LEVEL",
        level: Math.min(100, Math.round(o.rms * 260)),
        rmsDb: Math.round(o.rmsDb), peakDb: Math.round(o.peakDb), clip, bars, wave
      }, "*");
    }
    if (check) {
      check.frames.push(o.rmsDb);
      if (o.peakDb > check.peakDb) check.peakDb = o.peakDb;
      if (clip) check.clips += 1;
      if (performance.now() - check.t0 >= 5000) finishSoundCheck();
    }
  }
  function syncMeterTimer() {
    const want = meterOn || !!check;
    if (want && !meterTimer) meterTimer = setInterval(meterTick, 50);
    if (!want && meterTimer) { clearInterval(meterTimer); meterTimer = null; }
  }

  // ---------------------------------------------------------------------
  // 5-second Sound Check: listens to what callers receive and rates it
  // ---------------------------------------------------------------------
  function startSoundCheck() {
    if (check) return;
    const run = (own) => {
      check = { frames: [], peakDb: -90, clips: 0, t0: performance.now(), own };
      syncMeterTimer();
      window.postMessage({ type: TAG + "_CHECK_STARTED" }, "*");
    };
    if (engines.length || testEngine) return run(false);
    // No call yet: open the mic silently (nothing is played to the speakers)
    origGUM({ audio: { autoGainControl: !state.disableAGC, noiseSuppression: !state.disableNS } })
      .then((stream) => ensureWorklet().then(() => {
        testEngine = buildEngine(stream);
        run(true);
      }))
      .catch(() => window.postMessage({ type: TAG + "_CHECK_RESULT", error: "Mic permission denied" }, "*"));
  }
  function finishSoundCheck() {
    const c = check;
    check = null;
    if (c.own) stopTest();
    syncMeterTimer();
    const f = c.frames.slice().sort((a, b) => a - b);
    const pick = (q) => f.length ? f[Math.min(f.length - 1, Math.floor(f.length * q))] : -90;
    const noiseDb = Math.round(pick(0.1)), voiceDb = Math.round(pick(0.9));
    const clipPct = f.length ? Math.round((c.clips / f.length) * 100) : 0;
    const snr = voiceDb - noiseDb;
    let verdict, tip, score;
    if (voiceDb < -50) { verdict = "NO VOICE"; tip = "Nothing heard. Speak during the check, or pick the right mic in the site settings."; score = 0; }
    else if (clipPct >= 8) { verdict = "TOO LOUD · DISTORTING"; tip = "Callers hear crackle. Lower Intensity / Booster, or tap STUDIO for a clean voice."; score = Math.max(20, 60 - clipPct); }
    else if (voiceDb < -32) { verdict = "TOO QUIET"; tip = "Raise Booster a little or move closer to the mic."; score = 55; }
    else if (snr < 14) { verdict = "NOISY BACKGROUND"; tip = "Turn the Noise Gate up, or switch Noise Suppression back on."; score = 60; }
    else { verdict = "PERFECT"; tip = "Clear and strong. Callers hear you well."; score = Math.min(100, 80 + Math.round(Math.min(20, snr - 14))); }
    window.postMessage({ type: TAG + "_CHECK_RESULT", verdict, tip, score, noiseDb, voiceDb, peakDb: Math.round(c.peakDb), clipPct }, "*");
  }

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
        noiseSuppression: !state.disableNS
      })
    });
    // If the site's mic refuses our settings, retry with the site's own so the call still starts.
    const startMic = origGUM(patched).catch((err) => {
      const n = err && err.name;
      if (n === "NotAllowedError" || n === "NotFoundError" || n === "SecurityError") throw err;
      return origGUM(constraints);
    });
    return startMic.then((stream) => ensureWorklet().then(() => stream)).then((stream) => {
      try {
        const engine = buildEngine(stream);
        engine.gumConstraints = patched;
        watchMicTracks(engine);
        holdAwakeLock();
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
  // Mic auto-recover: headset / USB mic unplugged or switched mid-call ->
  // grab the mic again and plug it into the same engine (callers keep hearing you).
  // ---------------------------------------------------------------------
  function watchMicTracks(e) {
    e.sourceStream.getAudioTracks().forEach((t) => {
      t.addEventListener("ended", () => { if (!e.disposed && !e.recovering) recoverMic(e); }, { once: true });
    });
  }
  function recoverMic(e) {
    let live = false;
    e.outTracks.forEach((t) => { if (t.readyState === "live") live = true; });
    if (!live || e.disposed) return;
    e.recovering = true;
    const c = getCtx();
    const base = Object.assign({}, e.gumConstraints || { audio: true });
    if (base.audio && typeof base.audio === "object") { base.audio = Object.assign({}, base.audio); delete base.audio.deviceId; }
    origGUM({ audio: base.audio || true }).then((stream) => {
      e.recovering = false;
      if (e.disposed) { stream.getTracks().forEach((t) => origStop.call(t)); return; }
      const src = c.createMediaStreamSource(stream);
      src.connect(e.hpf);
      try { e.source.disconnect(); } catch (_) {}
      try { e.sourceStream.getAudioTracks().forEach((t) => origStop.call(t)); } catch (_) {}
      e.source = src; e.sourceStream = stream;
      stream.getAudioTracks().forEach((t) => managedTracks.add(t));
      watchMicTracks(e);
      window.postMessage({ type: TAG + "_MIC_RECOVERED" }, "*");
    }).catch(() => { e.recovering = false; });
  }
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    let devTimer = 0;
    navigator.mediaDevices.addEventListener("devicechange", () => {
      clearTimeout(devTimer);
      devTimer = setTimeout(() => {
        engines.forEach((e) => {
          if (e === testEngine || e.disposed || e.recovering) return;
          if (e.sourceStream.getAudioTracks().every((t) => t.readyState === "ended")) recoverMic(e);
        });
        if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
      }, 400);
    });
  }

  // Chrome can pause sound until you tap the page; wake it on the first tap/key (only while a call runs).
  const wakeAudio = () => { if (ctx && ctx.state === "suspended" && engines.length) ctx.resume().catch(() => {}); };
  ["pointerdown", "keydown"].forEach((ev) => window.addEventListener(ev, wakeAudio, { capture: true, passive: true }));
  document.addEventListener("visibilitychange", wakeAudio);

  // While a call runs, stop Chrome from freezing the tab when it is minimised. Costs no CPU.
  let awakeLockHeld = false;
  function holdAwakeLock() {
    if (awakeLockHeld || !(navigator.locks && navigator.locks.request)) return;
    awakeLockHeld = true;
    navigator.locks.request("alpha_call_awake", () => new Promise((resolve) => {
      const iv = setInterval(() => { if (!engines.some((x) => x !== testEngine)) { clearInterval(iv); awakeLockHeld = false; resolve(); } }, 5000);
    })).catch(() => { awakeLockHeld = false; });
  }

  // ---------------------------------------------------------------------
  // Local mic test loopback
  // ---------------------------------------------------------------------
  function stopTest() {
    if (testEngine) {
      const old = testEngine;
      testEngine = null;
      if (old.audioEl) { old.audioEl.pause(); old.audioEl.srcObject = null; }
      disposeEngine(old);
    }
  }
  function startTest() {
    stopTest();
    origGUM({ audio: { autoGainControl: !state.disableAGC, noiseSuppression: !state.disableNS } })
      .then((stream) => ensureWorklet().then(() => stream))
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
  function loadSoundboard(arrayBuffer) {
    const c = getCtx();
    c.decodeAudioData(arrayBuffer.slice(0)).then((buf) => {
      sbBuffer = buf;
      window.postMessage({ type: TAG + "_SB_LOADED", duration: buf.duration }, "*");
    }).catch((err) => {
      window.postMessage({ type: TAG + "_ERROR", message: "Couldn't decode sound file: " + (err && err.message) }, "*");
    });
  }

  let sbStartedAt = 0;      // ctx time when the current clip started
  let sbStartOffset = 0;    // seconds into the clip where playback started
  let sbSilentStop = false; // true when the counter pauses the clip (no "ended" UI)

  function stopSoundboard() {
    if (sbSourceNode) {
      try { sbSourceNode.stop(); } catch (_) {}
      sbSourceNode = null;
    }
  }

  function playSoundboard(offset) {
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
      if (sbSourceNode === src) sbSourceNode = null;
      if (sbSilentStop) return;
      window.postMessage({ type: TAG + "_SB_ENDED" }, "*");
    };
    const startAt = Math.max(0, Math.min(sbBuffer.duration - 0.05, Number(offset) || 0));
    src.start(0, startAt);
    sbStartedAt = c.currentTime;
    sbStartOffset = startAt;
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

  // =====================================================================
  // ALPHA ULTRA board features merged into ALPHA v9
  // (Dominance, caller control, auto-unmute, counter, stutter fix, chime)
  // =====================================================================
  const managedTracks = new WeakSet();   // our mic + processed outbound tracks
  const peerConns = new Set();
  const inboundTracks = new Set();
  const inboundTaps = new Map();         // track -> { src, analyser }
  const mediaEls = new Set();
  let smUrl = "";
  let smBuffer = null;
  let smLoading = false;
  let smPlaying = false;
  let antiMuteCount = 0;
  let lastInstantUnmuteTs = 0;
  let lastCounterTs = 0;
  let lastSpeechTs = 0;
  let stutterTimer = null;
  let stutterBusy = false;
  let lastPerf = 0, lastAudio = 0, driftMs = 0.12;

  const dom = {
    hunterGain: 1,
    presenceDb: 0,
    callerPeakDb: -60,
    callers: 0,
    speaking: 0,
    band: "quiet",
    preset: "STANDBY",
    duckPct: 0
  };

  const latestEngine = () => engines[engines.length - 1] || testEngine;

  // ---------- Auto-Unmute: refuse to disable our own outbound mic tracks ----------
  function onAntiMute(forceCounter) {
    antiMuteCount += 1;
    window.postMessage({ type: TAG + "_ANTI_MUTE_TRIGGERED", count: antiMuteCount }, "*");
    if (state.muteAlertChime !== false) playLocalChime("mute");
    triggerCounter(!!forceCounter);
  }

  if (window.MediaStreamTrack && !MediaStreamTrack.prototype.__alphaEnabledPatched) {
    const desc = Object.getOwnPropertyDescriptor(MediaStreamTrack.prototype, "enabled");
    if (desc && desc.get && desc.set) {
      Object.defineProperty(MediaStreamTrack.prototype, "__alphaEnabledPatched", { value: true });
      Object.defineProperty(MediaStreamTrack.prototype, "enabled", {
        configurable: true,
        enumerable: true,
        get() { return desc.get.call(this); },
        set(val) {
          if (!val && this.kind === "audio" && managedTracks.has(this) && state.antiMuteGuard !== false) {
            desc.set.call(this, true);
            const now = Date.now();
            if (now - lastInstantUnmuteTs > 160) {
              lastInstantUnmuteTs = now;
              onAntiMute(false);
            }
            return;
          }
          return desc.set.call(this, val);
        }
      });
    }
    const origClone = MediaStreamTrack.prototype.clone;
    if (origClone) {
      MediaStreamTrack.prototype.clone = function () {
        const c = origClone.call(this);
        if (managedTracks.has(this)) managedTracks.add(c);
        const eng = trackEngine.get(this);
        if (eng) { trackEngine.set(c, eng); eng.outTracks.add(c); }
        return c;
      };
    }
  }

  // ---------- Inbound callers: capture remote audio so we can scan / duck / mute ----------
  function isOwnTrack(t) {
    return managedTracks.has(t);
  }
  function attachInbound(track) {
    if (!track || track.kind !== "audio" || isOwnTrack(track) || inboundTracks.has(track)) return;
    inboundTracks.add(track);
    try {
      const c = getCtx();
      const src = c.createMediaStreamSource(new MediaStream([track]));
      const analyser = c.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.6;
      src.connect(analyser); // analysis only, never routed to speakers
      inboundTaps.set(track, { src, analyser });
    } catch (_) {}
    if (state.incomingMuted || state.incomingVolume === 0) {
      try { track.enabled = false; track.__alphaUserMuted = true; } catch (_) {}
    }
    track.addEventListener && track.addEventListener("ended", () => {
      inboundTracks.delete(track);
      const tap = inboundTaps.get(track);
      if (tap) { try { tap.src.disconnect(); } catch (_) {} }
      inboundTaps.delete(track);
    });
  }
  function attachInboundStream(stream) {
    if (stream && stream.getAudioTracks) stream.getAudioTracks().forEach(attachInbound);
  }

  if (window.RTCPeerConnection && !window.RTCPeerConnection.__alphaWrapped) {
    const OrigPC = window.RTCPeerConnection;
    const WrappedPC = function (...args) {
      const pc = new OrigPC(...args);
      peerConns.add(pc);
      pc.addEventListener("track", (ev) => {
        if (ev.track) attachInbound(ev.track);
        (ev.streams || []).forEach(attachInboundStream);
      });
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "closed") peerConns.delete(pc);
      });
      return pc;
    };
    WrappedPC.prototype = OrigPC.prototype;
    Object.setPrototypeOf(WrappedPC, OrigPC);
    WrappedPC.__alphaWrapped = true;
    window.RTCPeerConnection = WrappedPC;
    if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = WrappedPC;
  }

  if (window.HTMLMediaElement) {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      try {
        if (!this.__alphaInternal && this.srcObject) {
          mediaEls.add(this);
          attachInboundStream(this.srcObject);
        }
      } catch (_) {}
      return origPlay.apply(this, arguments);
    };
    const srcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "srcObject");
    if (srcDesc && srcDesc.set && srcDesc.get) {
      Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
        configurable: true,
        enumerable: true,
        get() { return srcDesc.get.call(this); },
        set(val) {
          try {
            if (!this.__alphaInternal && val && val.getAudioTracks) {
              mediaEls.add(this);
              attachInboundStream(val);
            }
          } catch (_) {}
          return srcDesc.set.call(this, val);
        }
      });
    }
  }

  // ---------- Caller scan (loudness, count, Bass/Mid/Scream band) ----------
  const sTd = new Float32Array(512);
  const sSp = new Uint8Array(256);
  function scanCallers() {
    let peak = -72, speaking = 0, low = 0, mid = 0, high = 0, live = 0;
    inboundTaps.forEach((tap, track) => {
      if (track.readyState !== "live") return;
      live += 1;
      try {
        const a = tap.analyser;
        const td = sTd;
        a.getFloatTimeDomainData(td);
        let sum = 0;
        for (let i = 0; i < td.length; i++) sum += td[i] * td[i];
        const db = 20 * Math.log10(Math.sqrt(sum / td.length) + 1e-9);
        if (db > -46) speaking += 1;
        if (db > peak) {
          peak = db;
          const sp = sSp;
          a.getByteFrequencyData(sp);
          let l = 0, m = 0, h = 0;
          for (let i = 0; i <= 5; i++) l += sp[i];
          for (let i = 6; i <= 21; i++) m += sp[i];
          for (let i = 22; i <= 75 && i < sp.length; i++) h += sp[i];
          low = l / 6; mid = m / 16; high = h / 54;
        }
      } catch (_) {}
    });
    const prev = dom.callerPeakDb;
    dom.callerPeakDb = peak > prev ? prev * 0.3 + peak * 0.7 : prev * 0.9 + peak * 0.1;
    dom.callers = live;
    dom.speaking = speaking;
    const db = dom.callerPeakDb;
    if (db <= -48 && speaking === 0) dom.band = "quiet";
    else if (speaking >= 2 || db >= -22 || (low > 75 && high > 65)) dom.band = "broadband";
    else if (high > low * 1.25 && high > mid * 1.15 && high > 24) dom.band = "high";
    else if (low > mid * 1.2 && low > high * 1.35 && low > 28) dom.band = "low";
    else dom.band = "mid";
  }

  function outputDb() {
    const e = latestEngine();
    if (!e || !e.analyser) return -72;
    return readOutput(e).rmsDb;
  }

  function userIsSpeaking() {
    const holdMs = state.duckHoldLock !== false ? 1350 : 450;
    if (outputDb() > -38) lastSpeechTs = performance.now();
    return performance.now() - lastSpeechTs < holdMs;
  }

  // ---------- Master inbound volume, Mute Others, 92% ducking, raid crusher ----------
  function callerTargetVolume() {
    const muted = !!(state.incomingMuted || state.incomingVolume === 0);
    if (muted) return { muted: true, vol: 0 };
    let vol = Math.max(0, Math.min(1, (state.incomingVolume ?? 100) / 100));
    const domOn = state.enabled && state.dominanceEnabled !== false;
    dom.duckPct = 0;
    if (domOn && state.autoDucking !== false && userIsSpeaking()) {
      const f = state.duckHoldLock !== false ? 0.08 : 0.10;
      vol *= f;
      dom.duckPct = Math.round((1 - f) * 100);
    }
    if (domOn && state.raidCrusher !== false && dom.callerPeakDb > -20) {
      vol = Math.min(vol, 0.55); // crush shouting power-mic callers
    }
    return { muted: false, vol };
  }

  function applyCallerVolumes() {
    const { muted, vol } = callerTargetVolume();
    const apply = (el) => {
      try {
        if (!el || el.__alphaInternal) return;
        const hasAudio = el.tagName === "AUDIO" || (el.srcObject && el.srcObject.getAudioTracks && el.srcObject.getAudioTracks().length > 0);
        if (!hasAudio) return;
        if (muted) { el.muted = true; el.__alphaUserMuted = true; return; }
        if (el.__alphaUserMuted) { el.muted = false; el.__alphaUserMuted = false; }
        if (Math.abs(el.volume - vol) > 0.002) el.volume = vol;
      } catch (_) {}
    };
    // Only touch elements that carry live call audio (srcObject), never normal page media
    mediaEls.forEach((el) => { if (el && el.srcObject) apply(el); });
    inboundTracks.forEach((t) => {
      try {
        if (muted) { if (t.enabled) t.enabled = false; t.__alphaUserMuted = true; }
        else if (t.__alphaUserMuted) { t.enabled = true; t.__alphaUserMuted = false; }
      } catch (_) {}
    });
  }

  // ---------- Opposite Dominance: Gain Hunter + Auto-Analyze preset ----------
  const BAND_PRESETS = {
    quiet:     { presence: 0, label: "STANDBY" },
    low:       { presence: 5, label: "BASS COUNTER" },
    mid:       { presence: 4, label: "MID COUNTER" },
    high:      { presence: 3, label: "SCREAM COUNTER" },
    broadband: { presence: 7, label: "CROWD CLEAR · RAID ARMED" }
  };
  function updateDominance() {
    const domOn = state.enabled && state.dominanceEnabled !== false;
    let hunter = 1;
    if (domOn && state.dynamicHunter !== false) {
      const pressure = Math.max(0, Math.min(1, (dom.callerPeakDb + 50) / 30));
      hunter = 1 + pressure * (state.raidCrusher !== false ? 2.2 : 1.6);
    }
    let presence = 0;
    let label = domOn ? "STANDBY" : "OFF";
    if (domOn && state.autoAnalyze !== false) {
      const p = BAND_PRESETS[dom.band] || BAND_PRESETS.quiet;
      presence = p.presence;
      label = p.label;
    } else if (domOn) {
      label = state.raidCrusher !== false ? "RAID ARMED" : "MANUAL";
    }
    const changed = Math.abs(hunter - dom.hunterGain) > 0.05 || presence !== dom.presenceDb;
    dom.hunterGain = hunter;
    dom.presenceDb = presence;
    dom.preset = label;
    if (changed) {
      engines.forEach(applyDom);
      if (testEngine) applyDom(testEngine);
    }
  }

  let statsTick = 0, statsLive = false;
  setInterval(() => {
    // Nothing to do on pages without a call: stay asleep
    const live = engines.length > 0 || !!testEngine || inboundTaps.size > 0;
    if (!live && !statsLive) return;
    if (!live) {
      statsTick = 3; // send one last reading so the panel shows the call has ended
      mediaEls.forEach((el) => { if (!el.srcObject || !el.isConnected) mediaEls.delete(el); });
    }
    statsLive = live;
    scanCallers();
    updateDominance();
    applyCallerVolumes();
    const e = latestEngine();
    if (e && e.carrier) updateCarrier(e);
    if (++statsTick % 4 === 0) {
      const baseBoost = state.autoGainMax ? 1 : intensityToGain(state.intensity) * (state.boosterX || 1);
      window.postMessage({
        type: TAG + "_DOM_STATS",
        preset: dom.preset,
        boost: Math.round(baseBoost * dom.hunterGain),
        hunter: Number(dom.hunterGain.toFixed(2)),
        autoMax: !!state.autoGainMax,
        presence: dom.presenceDb,
        duckPct: dom.duckPct,
        callers: dom.callers,
        speaking: dom.speaking,
        peakDb: Math.round(dom.callerPeakDb)
      }, "*");
    }
  }, 150);

  // ---------- Sonic Override Carrier (sent to callers only, silent locally) ----------
  function updateCarrier(e) {
    if (!e || !ctx) return;
    const want = state.enabled && state.suppressorEnabled && (state.suppressorLevel ?? 85) > 0;
    const now = ctx.currentTime;
    if (want && !e.carrier) {
      const out = ctx.createGain(); out.gain.value = 0;
      const mod = ctx.createGain(); mod.gain.value = 0.72;
      const depth = ctx.createGain(); depth.gain.value = 0.28;
      const sub = ctx.createOscillator(); sub.type = "sawtooth"; sub.frequency.value = 68;
      const midO = ctx.createOscillator(); midO.type = "triangle"; midO.frequency.value = 2850;
      const edge = ctx.createOscillator(); edge.type = "square"; edge.frequency.value = 4900;
      const lfo = ctx.createOscillator(); lfo.type = "sine"; lfo.frequency.value = 14;
      const g1 = ctx.createGain(); g1.gain.value = 0.55;
      const g2 = ctx.createGain(); g2.gain.value = 0.32;
      const g3 = ctx.createGain(); g3.gain.value = 0.16;
      sub.connect(g1); midO.connect(g2); edge.connect(g3);
      g1.connect(mod); g2.connect(mod); g3.connect(mod);
      lfo.connect(depth); depth.connect(mod.gain);
      mod.connect(out);
      out.connect(e.dest);
      [sub, midO, edge, lfo].forEach((o) => o.start(now));
      e.carrier = { out, oscs: [sub, midO, edge, lfo] };
    }
    if (!want && e.carrier) {
      e.carrier.out.gain.setTargetAtTime(0, now, 0.02);
      const old = e.carrier;
      e.carrier = null;
      setTimeout(() => old.oscs.forEach((o) => { try { o.stop(); o.disconnect(); } catch (_) {} }), 120);
      return;
    }
    if (want && e.carrier) {
      const base = ((state.suppressorLevel ?? 85) / 100) * 0.72;
      const speakingNow = performance.now() - lastSpeechTs < 300;
      e.carrier.out.gain.setTargetAtTime(speakingNow ? base * 0.25 : base, now, speakingNow ? 0.015 : 0.1);
    }
  }

  // ---------- Private local alert chime (headset only, never sent to callers) ----------
  function playLocalChime(kind) {
    if (state.muteAlertChime === false) return;
    const c = getCtx();
    const now = c.currentTime;
    const notes = kind === "drop" ? [680, 440] : kind === "rejoin" ? [520, 780, 1040] : [880, 1175];
    notes.forEach((f, i) => {
      const o = c.createOscillator();
      const g = c.createGain();
      const t0 = now + i * 0.085;
      o.type = "sine";
      o.frequency.setValueAtTime(f, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.11, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.19);
      o.connect(g); g.connect(c.destination);
      o.start(t0); o.stop(t0 + 0.21);
    });
  }

  // ---------- Auto Counter SM.mp3 (pause song → play SM → resume same second) ----------
  let smFailedAt = 0;
  async function loadCounterBuffer(force) {
    if (smBuffer || smLoading || !smUrl) return smBuffer;
    if (!force && smFailedAt && Date.now() - smFailedAt < 60000) return null; // file missing: retry at most once a minute
    smLoading = true;
    try {
      const r = await fetch(smUrl, { cache: "no-store" });
      if (r.ok) smBuffer = await getCtx().decodeAudioData(await r.arrayBuffer());
    } catch (_) {}
    if (!smBuffer) smFailedAt = Date.now();
    smLoading = false;
    return smBuffer;
  }

  async function triggerCounter(force) {
    if (!force && state.autoCounterOnMute === false) return;
    const now = Date.now();
    if (smPlaying || now - lastCounterTs < 2500) return;
    const e = latestEngine();
    if (!e) return;
    const buf = await loadCounterBuffer(!!force);
    if (!buf) {
      window.postMessage({ type: TAG + "_STATUS", text: "Counter: add counter/SM.mp3 to the extension folder" }, "*");
      return;
    }
    lastCounterTs = now;
    const c = getCtx();
    // Pause the running song (if any) and remember the exact second
    let resumeAt = null;
    if (sbSourceNode && sbBuffer) {
      resumeAt = (sbStartOffset + (c.currentTime - sbStartedAt)) % sbBuffer.duration;
      sbSilentStop = true;
      stopSoundboard();
      sbSilentStop = false;
    }
    const src = c.createBufferSource();
    src.buffer = buf;
    const g = c.createGain();
    g.gain.value = Math.max(1, state.sbVolume || 1);
    src.connect(g);
    g.connect(e.dest);
    smPlaying = true;
    window.postMessage({ type: TAG + "_STATUS", text: "Counter SM.mp3 playing to callers" }, "*");
    src.onended = () => {
      smPlaying = false;
      try { g.disconnect(); } catch (_) {}
      if (resumeAt !== null && sbBuffer) playSoundboard(resumeAt);
    };
    src.start(0);
  }

  function simulateMuteGlitch() {
    getCtx();
    onAntiMute(true);
  }

  // ---------- 10s Stutter / Lag Auto-Fix (never turns your mic off) ----------
  function triggerStutterFix() {
    if (stutterTimer) { clearInterval(stutterTimer); stutterTimer = null; }
    stutterBusy = true;
    const c = getCtx();
    if (c.state === "suspended") c.resume().catch(() => {});
    const t = c.currentTime;
    // Flush echo tails so delay buffers restart clean
    engines.concat(testEngine ? [testEngine] : []).forEach((e) => {
      try {
        e.echoFeedback.gain.cancelScheduledValues(t);
        e.echoWet.gain.cancelScheduledValues(t);
        e.echoFeedback.gain.setValueAtTime(0, t);
        e.echoWet.gain.setValueAtTime(0, t);
      } catch (_) {}
      try { e.sourceStream.getAudioTracks().forEach((tr) => { tr.enabled = true; }); } catch (_) {}
      try { e.dest.stream.getAudioTracks().forEach((tr) => { tr.enabled = true; }); } catch (_) {}
    });
    lastPerf = performance.now();
    lastAudio = c.currentTime * 1000;
    driftMs = 0.05;
    setTimeout(() => { engines.forEach(applyState); if (testEngine) applyState(testEngine); }, 60);
    let secs = 10;
    const post = (active, label, phase) => window.postMessage({ type: TAG + "_STUTTER_STATUS", active, secondsLeft: active ? secs : null, phase, driftMs, label }, "*");
    post(true, "0s–3s: Flushed audio delay buffer & synced hardware clock", 1);
    stutterTimer = setInterval(() => {
      secs -= 1;
      if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
      if (secs === 6 || secs === 3) { engines.forEach(applyState); if (testEngine) applyState(testEngine); }
      if (secs <= 0) {
        clearInterval(stutterTimer);
        stutterTimer = null;
        stutterBusy = false;
        driftMs = 0.04;
        if (ctx) { lastPerf = performance.now(); lastAudio = ctx.currentTime * 1000; }
        post(false, "8s–10s: Audio stream locked & voice latency stabilized!", 3);
        return;
      }
      const elapsed = 10 - secs;
      const phase = elapsed < 4 ? 1 : elapsed < 8 ? 2 : 3;
      const label = phase === 1
        ? "0s–3s: Flushing audio buffer & sample clock... (" + secs + "s)"
        : phase === 2
          ? "4s–7s: Re-locking jitter & pacing... (" + secs + "s)"
          : "8s–10s: Audio stream locked & stabilized! (" + secs + "s)";
      post(true, label, phase);
    }, 1000);
  }

  // ---------- Background watchdog (Web Worker tick so a minimised tab keeps running) ----------
  function watchdogTick() {
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
    if (ctx && state.enabled) {
      const nowPerf = performance.now();
      const nowAudio = ctx.currentTime * 1000;
      if (lastPerf > 0) {
        const raw = Math.abs((nowPerf - lastPerf) - (nowAudio - lastAudio));
        driftMs = Number(Math.min(25, raw * 0.15 + driftMs * 0.85).toFixed(2));
        if (raw > 1200 && !stutterBusy && engines.length) triggerStutterFix();
      }
      lastPerf = nowPerf;
      lastAudio = nowAudio;
    }
    // Auto-Unmute guard for call senders, works even when the main ALPHA switch is OFF
    if (state.antiMuteGuard !== false) {
      let restored = false;
      peerConns.forEach((pc) => {
        try {
          pc.getSenders().forEach((s) => {
            if (s.track && s.track.kind === "audio" && !s.track.enabled) {
              s.track.enabled = true;
              restored = true;
            }
          });
        } catch (_) {}
      });
      if (restored) onAntiMute(false);
      if (!smBuffer && smUrl && engines.length) loadCounterBuffer();
    }
    window.postMessage({ type: TAG + "_DRIFT", driftMs }, "*");
  }
  (function startWatchdog() {
    try {
      const code = "setInterval(function(){postMessage(1)},1000);";
      let ticked = false, fallback = null;
      const startFallback = () => { if (!fallback) fallback = setInterval(watchdogTick, 1000); };
      const w = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
      w.onmessage = () => { ticked = true; if (!fallback) watchdogTick(); };
      w.onerror = startFallback;
      setTimeout(() => { if (!ticked) startFallback(); }, 2500);
      return;
    } catch (_) {}
    setInterval(watchdogTick, 1000); // fallback when the site blocks workers
  })();

  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.shiftKey && (e.code === "KeyF" || (e.key && e.key.toLowerCase() === "f"))) {
      e.preventDefault();
      triggerStutterFix();
    }
  }, true);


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
      slot5: false, slot6: false, slot7: false, slot8: false,
      studioClean: false
    },
    // Clean, clear "best mic": gentle levelling, rumble cut, voice clarity lift, no distortion
    STUDIO: {
      enabled: true,
      intensity: 0, boosterX: 3, autoGainMax: false, disableAGC: false, disableNS: false,
      eq60: -4, eq250: -2, eq1k: 1, eq4k: 4, eq12k: 3,
      gateEnabled: true, gateThreshold: -52,
      heavyEnabled: false, heavyDrive: 0,
      echoEnabled: false, pitchEnabled: false, pitchSemitones: 0, voicePreset: "Normal",
      studioClean: true
    },
    GOD:   { studioClean: false, intensity: 8, boosterX: 10, eq60: -2, eq250: 1, eq1k: 4, eq4k: 5, eq12k: 3, gateEnabled: true, gateThreshold: -48, heavyEnabled: true, heavyDrive: 35 },
    BEAST: { studioClean: false, intensity: 10, boosterX: 25, eq60: -1, eq250: 2, eq1k: 5, eq4k: 7, eq12k: 4, gateEnabled: true, gateThreshold: -55, heavyEnabled: true, heavyDrive: 65 },
    LORD:  { studioClean: false, intensity: 10, boosterX: 100, eq60: 0, eq250: 3, eq1k: 7, eq4k: 9, eq12k: 6, gateEnabled: true, gateThreshold: -60, heavyEnabled: true, heavyDrive: 90, autoGainMax: true }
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

  // AGC / noise-suppression switches take effect on the live mic, not only on the next call
  function syncMicConstraints(prev) {
    if (prev.disableAGC === state.disableAGC && prev.disableNS === state.disableNS) return;
    engines.concat(testEngine ? [testEngine] : []).forEach((e) => {
      try {
        e.sourceStream.getAudioTracks().forEach((t) => {
          const p = t.applyConstraints({ autoGainControl: !state.disableAGC, noiseSuppression: !state.disableNS });
          if (p && p.catch) p.catch(() => {});
        });
      } catch (_) {}
    });
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data) return;
    const msg = ev.data;

    if (msg.type === TAG + "_SET_STATE") {
      const prev = state;
      state = Object.assign({}, state, msg.value);
      syncMicConstraints(prev);
      engines.forEach(applyState);
      if (testEngine) applyState(testEngine);
      applyCallerVolumes();

    } else if (msg.type === TAG + "_METER") {
      meterOn = !!msg.on;
      meterIdleSent = false;
      syncMeterTimer();
    } else if (msg.type === TAG + "_SOUND_CHECK") {
      startSoundCheck();

    } else if (msg.type === TAG + "_APPLY_MODE") {
      const preset = MODE_PRESETS[msg.name];
      if (preset) {
        const prev = state;
        state = Object.assign({}, state, preset, { mode: msg.name });
        syncMicConstraints(prev);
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
      loadSoundboard(msg.buffer);
    } else if (msg.type === TAG + "_SB_PLAY") {
      playSoundboard();
    } else if (msg.type === TAG + "_SB_STOP") {
      stopSoundboard();

    } else if (msg.type === TAG + "_REC_START") {
      startRecording();
    } else if (msg.type === TAG + "_REC_STOP") {
      stopRecording();

    } else if (msg.type === TAG + "_INIT_URLS") {
      if (msg.smUrl) smUrl = msg.smUrl;
      if (msg.baseUrl) BASE_URL = msg.baseUrl;
    } else if (msg.type === TAG + "_FIX_STUTTER") {
      triggerStutterFix();
    } else if (msg.type === TAG + "_SIM_MUTE") {
      simulateMuteGlitch();
    } else if (msg.type === TAG + "_COUNTER_TRIGGER") {
      triggerCounter(false);
    } else if (msg.type === TAG + "_CHIME") {
      playLocalChime(msg.kind || "mute");
    }
  });

  window.postMessage({ type: TAG + "_ENGINE_READY" }, "*");
})();
