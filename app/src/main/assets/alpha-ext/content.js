/* ALPHA Mic Booster — v9 panel + ALPHA ULTRA call features (content script, isolated world) */
(async function () {
  if (window.top !== window.self || window.__alphaPanelBuilt) return;
  window.__alphaPanelBuilt = true;

  const LOGO_URL = chrome.runtime.getURL("theme/logo.png");
  const BG_URL = chrome.runtime.getURL("theme/bg.jpg");
  const OWNER_TELEGRAM = "@ALPHZ";
  const HOST = location.hostname;
  // Call guards (auto-unmute clicks, auto-react, end-call lock, auto-rejoin) only run on call sites
  const CALL_SITE = /(^|\.)(web\.whatsapp\.com|web\.telegram\.org|sharechat\.com|discord\.com|instagram\.com)$/i.test(HOST);
  const IS_WHATSAPP = HOST === "web.whatsapp.com";

  // ALPHA ULTRA fonts (Orbitron + Rajdhani). Registered on the page document so the
  // shadow-root panel can use them.
  (async function loadFonts() {
    if (window.__alphaFontsLoaded) return;
    window.__alphaFontsLoaded = true;
    try {
      const face = async (family, path, weight) => {
        const r = await fetch(chrome.runtime.getURL(path));
        const f = new FontFace(family, await r.arrayBuffer(), { weight, style: "normal" });
        await f.load();
        document.fonts.add(f);
      };
      await Promise.all([
        face("AlphaOrbitron", "fonts/orbitron-bold.woff2", "700"),
        face("AlphaRajdhani", "fonts/rajdhani-semibold.woff2", "600"),
        face("AlphaRajdhani", "fonts/rajdhani-bold.woff2", "700")
      ]);
    } catch (err) {
      console.warn("[ALPHA] font load failed", err);
    }
  })();

  // -----------------------------------------------------------------
  // License-locked placeholder (shown until the seller approves this copy)
  // -----------------------------------------------------------------
  function showLockScreen(status) {
    if (document.getElementById("alpha-lock-host")) return;
    const host = document.createElement("div");
    host.id = "alpha-lock-host";
    host.style.cssText = "all:initial;position:fixed;top:70px;right:12px;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "open" });
    const st = document.createElement("style");
    st.textContent = `
      *{box-sizing:border-box;}
      .card{width:260px;border-radius:22px;overflow:hidden;position:relative;color:#f4f4f5;
        font-family:'AlphaRajdhani',system-ui,sans-serif;
        background:linear-gradient(180deg,rgba(7,8,11,.86),rgba(7,8,11,.96)),url('${BG_URL}') center 22%/cover no-repeat;
        border:1px solid rgba(255,255,255,.16);box-shadow:0 28px 72px rgba(0,0,0,.9),inset 0 1px 0 rgba(255,255,255,.14);padding:16px;}
      .top{display:flex;align-items:center;gap:10px;margin-bottom:10px;}
      .top img{width:40px;height:40px;border-radius:50%;border:2px solid #34d399;object-fit:cover;}
      .t{font-family:'AlphaOrbitron',sans-serif;font-size:15px;font-weight:800;letter-spacing:.08em;}
      .s{font-size:10px;color:#a1a1aa;letter-spacing:.1em;text-transform:uppercase;}
      .msg{font-size:12px;color:#d4d4d8;line-height:1.4;margin-bottom:10px;}
      .box{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:9px 10px;margin-bottom:10px;}
      .lbl{font-size:11px;font-weight:700;margin-bottom:5px;}
      .row{display:flex;align-items:center;gap:6px;}
      .id{font-family:ui-monospace,monospace;font-size:9px;color:#d4d4d8;word-break:break-all;flex:1;line-height:1.5;}
      button{font-family:inherit;cursor:pointer;font-weight:700;}
      .copy{padding:5px 9px;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.08);color:#f4f4f5;font-size:10px;}
      .check{width:100%;padding:9px;border-radius:13px;border:1px solid rgba(52,211,153,.55);
        background:linear-gradient(180deg,rgba(16,185,129,.24),rgba(16,185,129,.13));color:#ecfdf5;font-size:12px;}
    `;
    shadow.appendChild(st);
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div class="top"><img src="${LOGO_URL}" alt=""><div><div class="t">ALPHA</div><div class="s">v9.3 \u00B7 Mic Booster</div></div></div>
      <div class="msg" id="msg"></div>
      <div class="box"><div class="lbl">Owner \u00B7 Telegram ${OWNER_TELEGRAM}</div>
        <div class="row"><div class="id" id="idv">Loading ID\u2026</div><button class="copy" id="copy">Copy</button></div></div>
      <button class="check" id="check">Check again</button>`;
    shadow.appendChild(card);
    const msg = card.querySelector("#msg");
    const setMsg = (s) => { msg.textContent = (s === "revoked" ? "License revoked" : "Waiting for approval") + ". Send the ID below to the owner on Telegram to activate this copy."; };
    setMsg(status);
    const idVal = card.querySelector("#idv");
    chrome.runtime.sendMessage({ type: "JMB_GET_BUYER_ID" }, (res) => { idVal.textContent = (res && res.buyerUuid) || "unavailable"; });
    const copyBtn = card.querySelector("#copy");
    copyBtn.addEventListener("click", () => {
      navigator.clipboard.writeText(idVal.textContent).then(() => { copyBtn.textContent = "Copied"; setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200); });
    });
    const btn = card.querySelector("#check");
    btn.addEventListener("click", () => {
      btn.textContent = "Checking\u2026";
      chrome.runtime.sendMessage({ type: "JMB_LICENSE_RECHECK" }, (res) => {
        btn.textContent = "Check again";
        const s = res && res.status;
        if (s === "approved") { host.remove(); window.__alphaPanelBuilt = false; location.reload(); }
        else setMsg(s || "pending");
      });
    });
    document.documentElement.appendChild(host);
  }

  const { jmbLicenseStatus } = await chrome.storage.local.get("jmbLicenseStatus");
  const alphaTestMode = typeof TEST_MODE !== "undefined" && TEST_MODE;
  if (alphaTestMode && jmbLicenseStatus !== "approved") chrome.storage.local.set({ jmbLicenseStatus: "approved" });
  if (!alphaTestMode && jmbLicenseStatus !== "approved") { showLockScreen(jmbLicenseStatus); return; }

  // Engine (inject.js) is loaded by the manifest as a MAIN-world content script.

  function escapeHtml(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // Default values for the features merged in from the ALPHA ULTRA board
  const ULTRA_DEFAULTS = {
    incomingVolume: 100, incomingMuted: false,
    dominanceEnabled: true, autoAnalyze: true, dynamicHunter: true,
    autoDucking: true, duckHoldLock: true, raidCrusher: true,
    suppressorEnabled: false, suppressorLevel: 85,
    autoRejoinCall: true, muteAlertChime: true,
    antiMuteGuard: true, autoReactOnMute: true, autoCounterOnMute: true,
    endCallLock: false, whatsappFontSync: true, whatsappFontStyle: "rajdhani"
  };
  const ULTRA_KEYS = Object.keys(ULTRA_DEFAULTS);

  // -----------------------------------------------------------------
  // Panel styles — ALPHA ULTRA theme (dark glass, emerald accents, Orbitron/Rajdhani)
  // -----------------------------------------------------------------
  const STYLE = `
    :host{ all:initial; position:fixed; top:70px; right:12px; z-index:2147483647;
      font-family:'AlphaRajdhani',system-ui,-apple-system,sans-serif; }
    *,*::before,*::after{ box-sizing:border-box; }
    button,input,select,textarea{ font-family:inherit; }
    .bubble{ display:none; position:relative; width:62px; height:62px; border-radius:50%; padding:0;
      background:#07080b; border:2px solid #10b981; cursor:pointer; overflow:visible;
      box-shadow:0 12px 30px rgba(0,0,0,.8),0 0 0 4px rgba(16,185,129,.14);
      transition:transform 160ms cubic-bezier(.16,1,.3,1); align-items:center; justify-content:center; }
    .bubble:hover{ transform:translate3d(0,-2px,0) scale(1.06); }
    .bubble img{ width:100%; height:100%; border-radius:50%; object-fit:cover; pointer-events:none; }
    .bubble .dot2{ position:absolute; bottom:1px; right:1px; width:14px; height:14px; border-radius:50%; background:#10b981; border:2px solid #07080b; }
    .panel-root.off .bubble{ border-color:rgba(244,63,94,.75); box-shadow:0 12px 30px rgba(0,0,0,.8),0 0 0 4px rgba(244,63,94,.14); }
    .panel-root.off .bubble .dot2{ background:#f43f5e; }
    .panel-root.closed .card{ display:none; }
    .panel-root.closed .bubble{ display:flex; }

    .card{ width:min(380px, calc(100vw - 24px)); max-height:calc(100vh - 90px); border-radius:26px; overflow:hidden;
      display:flex; flex-direction:column; color:#f4f4f5;
      background-image:linear-gradient(180deg,rgba(7,8,11,.88) 0%,rgba(7,8,11,.96) 100%),url('${BG_URL}');
      background-size:cover; background-position:center 22%;
      border:1px solid rgba(255,255,255,.16);
      box-shadow:0 28px 72px rgba(0,0,0,.9),inset 0 1px 0 rgba(255,255,255,.14); }
    .header{ display:flex; align-items:center; gap:9px; padding:10px 14px; background:rgba(7,8,11,.92);
      border-bottom:1px solid rgba(255,255,255,.1); cursor:grab; touch-action:none; flex-shrink:0; }
    .header img{ width:34px; height:34px; border-radius:50%; object-fit:cover; border:1.5px solid rgba(52,211,153,.75); flex-shrink:0; }
    .titles{ flex:1; min-width:0; }
    .wordmark{ font-family:'AlphaOrbitron',sans-serif; font-size:14px; font-weight:800; letter-spacing:.08em; color:#fafafa; }
    .sub{ font-size:10px; color:#a1a1aa; letter-spacing:.08em; text-transform:uppercase; }
    .icon-btn{ width:30px; height:30px; border-radius:50%; border:1px solid rgba(255,255,255,.18); background:rgba(255,255,255,.08);
      color:#e4e4e7; font-size:13px; cursor:pointer; display:flex; align-items:center; justify-content:center; flex-shrink:0; }

    .switch{ position:relative; width:40px; height:22px; flex-shrink:0; display:inline-block; }
    .switch input{ opacity:0; width:0; height:0; }
    .st{ position:absolute; inset:0; background:rgba(255,255,255,.1); border:1px solid rgba(255,255,255,.18); border-radius:999px; cursor:pointer; transition:background .15s,border-color .15s; }
    .st:before{ content:""; position:absolute; width:16px; height:16px; left:2px; top:2px; background:#e4e4e7; border-radius:50%; transition:left .15s; }
    input:checked + .st{ background:linear-gradient(180deg,rgba(16,185,129,.55),rgba(16,185,129,.35)); border-color:rgba(52,211,153,.75); }
    input:checked + .st:before{ left:20px; background:#ffffff; }

    .tabs{ display:flex; gap:6px; padding:8px 12px; background:rgba(7,8,11,.88); border-bottom:1px solid rgba(255,255,255,.1);
      overflow-x:auto; scrollbar-width:none; flex-shrink:0; }
    .tabs::-webkit-scrollbar{ display:none; }
    .tab{ padding:6px 11px; border-radius:999px; font-size:11px; font-weight:700; white-space:nowrap; flex-shrink:0;
      background:rgba(255,255,255,.07); border:1px solid rgba(255,255,255,.13); color:#a1a1aa; cursor:pointer; letter-spacing:.04em; }
    .tab.active{ background:linear-gradient(180deg,rgba(16,185,129,.24),rgba(16,185,129,.13)); border-color:rgba(52,211,153,.55); color:#ecfdf5; }

    .statusbar{ padding:9px 14px 0; flex-shrink:0; }
    .status{ display:flex; align-items:center; gap:7px; font-size:11.5px; color:#a1a1aa; margin-bottom:7px; font-weight:600; }
    .dot{ width:8px; height:8px; border-radius:50%; background:#52525b; flex-shrink:0; }
    .dot.active{ background:#34d399; box-shadow:0 0 8px rgba(52,211,153,.8); }
    .dot.error{ background:#f43f5e; }
    .meter{ height:7px; background:#09090b; border:1px solid rgba(255,255,255,.1); border-radius:4px; overflow:hidden; }
    .meter-fill{ height:100%; width:0%; background:linear-gradient(90deg,#34d399,#ffffff); transition:width .07s; }

    .body{ flex:1; overflow-y:auto; padding:12px; }
    .body::-webkit-scrollbar{ width:6px; }
    .body::-webkit-scrollbar-thumb{ background:rgba(255,255,255,.18); border-radius:999px; }
    .panel{ display:none; flex-direction:column; gap:12px; }
    .panel.active{ display:flex; }

    .glass{ background:linear-gradient(180deg,rgba(24,27,36,.80) 0%,rgba(12,14,20,.90) 100%); border:1px solid rgba(255,255,255,.13);
      border-radius:22px; padding:13px; box-shadow:inset 0 1px 0 rgba(255,255,255,.12),0 14px 32px rgba(0,0,0,.45);
      display:flex; flex-direction:column; gap:9px; }
    .bevel{ background:rgba(255,255,255,.045); border:1px solid rgba(255,255,255,.09); border-radius:16px; padding:10px 11px; display:flex; flex-direction:column; gap:6px; }
    .card-title,.section-label{ font-family:'AlphaOrbitron',sans-serif; font-size:12px; font-weight:800; letter-spacing:.04em; color:#fafafa; line-height:1.25; text-transform:uppercase; }
    .card-sub,.hint{ font-size:11px; color:#a1a1aa; line-height:1.35; }
    .mono{ font-family:ui-monospace,SFMono-Regular,monospace; font-variant-numeric:tabular-nums; }
    .rowx{ display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:12px; font-weight:600; color:#e4e4e7; }
    .grid-2{ display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px; }
    .grid-3{ display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:7px; }

    .row label{ display:flex; justify-content:space-between; font-size:12px; color:#d4d4d8; margin-bottom:4px; font-weight:600; }
    .row label .val{ color:#ffffff; font-family:ui-monospace,monospace; }
    input[type=range]{ -webkit-appearance:none; appearance:none; width:100%; height:18px; background:transparent; cursor:pointer; }
    input[type=range]::-webkit-slider-runnable-track{ height:7px; border-radius:999px; background:rgba(255,255,255,.12); }
    input[type=range]::-webkit-slider-thumb{ -webkit-appearance:none; appearance:none; width:18px; height:18px; margin-top:-5.5px; border-radius:50%; background:#ffffff; box-shadow:0 2px 8px rgba(0,0,0,.6); }
    .toggle-row{ display:flex; justify-content:space-between; align-items:center; gap:10px; font-size:12px; color:#e4e4e7; font-weight:600;
      background:rgba(255,255,255,.045); border:1px solid rgba(255,255,255,.09); border-radius:14px; padding:8px 11px; }

    .btn,.chip{ padding:7px 11px; border-radius:13px; border:1px solid rgba(255,255,255,.13); background:rgba(255,255,255,.07);
      color:#f4f4f5; font-size:11px; font-weight:700; cursor:pointer; transition:transform 140ms ease; }
    .btn:active,.chip:active,.switch-card:active,.white-btn:active{ transform:scale(.97); }
    .btn.active,.chip.active{ background:linear-gradient(180deg,rgba(16,185,129,.24),rgba(16,185,129,.13)); border-color:rgba(52,211,153,.55); color:#ecfdf5; }
    .btn:disabled{ opacity:.5; cursor:not-allowed; }
    .white-btn{ width:100%; padding:9px 12px; border-radius:13px; border:1px solid rgba(255,255,255,.95);
      background:linear-gradient(180deg,#ffffff,#ededf0); color:#09090b; font-size:11.5px; font-weight:800; cursor:pointer; }
    .mini-btn{ padding:3px 9px; border-radius:8px; border:1px solid rgba(255,255,255,.15); background:#18181b; color:#d4d4d8; font-size:10.5px; font-weight:700; cursor:pointer; }
    .mini-btn.active{ background:rgba(136,19,55,.55); border-color:rgba(244,63,94,.6); color:#fecdd3; }
    .switch-card{ width:100%; text-align:left; padding:10px 12px; border-radius:15px; border:1px solid rgba(255,255,255,.09);
      background:rgba(255,255,255,.045); color:#d4d4d8; cursor:pointer; display:flex; flex-direction:column; gap:2px; }
    .switch-card.active{ background:linear-gradient(180deg,rgba(16,185,129,.24),rgba(16,185,129,.13)); border-color:rgba(52,211,153,.55); color:#ecfdf5; }
    .switch-top{ display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:12px; font-weight:700; }
    .switch-sub{ font-size:10.5px; color:#a1a1aa; }
    .btn-wrap{ display:flex; flex-wrap:wrap; gap:6px; }
    .stat strong{ display:block; font-size:13px; color:#fff; margin-top:2px; }

    .modes{ display:grid; grid-template-columns:repeat(2,1fr); gap:7px; }
    .modes button{ background:rgba(255,255,255,.06); border:1px solid rgba(255,255,255,.13); color:#f4f4f5; padding:9px 4px; border-radius:13px;
      font-size:12px; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px; font-family:'AlphaOrbitron',sans-serif; letter-spacing:.05em; }
    .modes button img{ width:20px; height:20px; object-fit:contain; }
    .modes button.active{ background:linear-gradient(180deg,rgba(16,185,129,.24),rgba(16,185,129,.13)); border-color:rgba(52,211,153,.55); color:#ecfdf5; }
    .voice-grid{ display:grid; grid-template-columns:repeat(3,1fr); gap:6px; }
    .voice-grid button{ background:rgba(255,255,255,.06); border:1px solid rgba(255,255,255,.13); color:#f4f4f5; padding:8px 2px; border-radius:12px; font-size:11px; font-weight:700; cursor:pointer; }
    .voice-grid button.active{ background:linear-gradient(180deg,rgba(16,185,129,.24),rgba(16,185,129,.13)); border-color:rgba(52,211,153,.55); color:#ecfdf5; }
    .eq-grid{ display:flex; justify-content:space-between; gap:6px; height:140px; }
    .eq-band{ display:flex; flex-direction:column; align-items:center; flex:1; background:rgba(255,255,255,.045); border:1px solid rgba(255,255,255,.09); border-radius:14px; padding:6px 0; }
    .eq-band input[type=range]{ writing-mode:vertical-lr; direction:rtl; width:18px; height:96px; }
    .eq-band input[type=range]::-webkit-slider-runnable-track{ width:7px; height:auto; }
    .eq-band input[type=range]::-webkit-slider-thumb{ margin-top:0; margin-left:-5.5px; }
    .eq-band .lbl{ font-size:10px; color:#a1a1aa; margin-top:4px; }
    .eq-band .v{ font-size:10px; color:#fff; font-family:ui-monospace,monospace; }
    .test-btn,.reset-btn{ width:100%; padding:9px; border-radius:13px; border:1px solid rgba(255,255,255,.13); background:rgba(255,255,255,.07); color:#f4f4f5; font-size:12px; font-weight:700; cursor:pointer; }
    .modes button.wide{ grid-column:1 / -1; }
    .scope{ display:block; width:100%; height:76px; border-radius:12px; background:#06070a; border:1px solid rgba(255,255,255,.1); margin:7px 0; }
    .lv3{ display:grid; grid-template-columns:repeat(3,1fr); gap:6px; margin-bottom:8px; }
    .lv{ background:rgba(255,255,255,.05); border:1px solid rgba(255,255,255,.1); border-radius:11px; padding:5px 7px; font-size:10px; color:#a1a1aa; font-weight:700; letter-spacing:.06em; }
    .lv b{ display:block; font-family:ui-monospace,monospace; font-size:13px; color:#fff; margin-top:1px; letter-spacing:0; }
    .lv b.bad{ color:#fb7185; }
    .check-out{ margin-top:8px; border-radius:12px; padding:8px 10px; background:rgba(255,255,255,.05); border:1px solid rgba(255,255,255,.12); font-size:11.5px; color:#d4d4d8; line-height:1.4; }
    .check-out .vd{ font-family:'AlphaOrbitron',sans-serif; font-size:12px; font-weight:800; color:#6ee7b7; margin-bottom:3px; }
    .check-out.bad .vd{ color:#fb7185; }
    .check-out .nums{ font-family:ui-monospace,monospace; font-size:10.5px; color:#a1a1aa; margin-top:4px; }
    .test-btn.on{ background:linear-gradient(180deg,#34d399,#10b981); border-color:#34d399; color:#052e16; }
    .reset-btn{ color:#a1a1aa; font-size:11px; padding:7px; }
    .btn-row{ display:flex; gap:6px; }
    .btn-row button{ flex:1; padding:9px 4px; border-radius:13px; border:1px solid rgba(255,255,255,.13); background:rgba(255,255,255,.07); color:#f4f4f5; font-size:11.5px; font-weight:700; cursor:pointer; }
    .btn-row button.rec.on{ background:rgba(136,19,55,.55); border-color:rgba(244,63,94,.6); color:#fecdd3; }
    .btn-row button:disabled{ opacity:.5; cursor:not-allowed; }
    .sound-grid{ display:grid; grid-template-columns:repeat(2,1fr); gap:7px; }
    .sound-slot{ display:grid; grid-template-columns:1fr 42px; align-items:center; gap:5px; background:rgba(255,255,255,.045); border:1px solid rgba(255,255,255,.09); border-radius:14px; padding:5px; }
    .sound-pad{ width:100%; min-height:46px; border:1px solid rgba(255,255,255,.13); border-radius:11px; background:rgba(255,255,255,.06); color:#fff;
      display:flex; flex-direction:column; align-items:flex-start; justify-content:center; padding:6px 8px; cursor:pointer; }
    .sound-pad.active{ border-color:rgba(52,211,153,.75); background:rgba(16,185,129,.18); }
    .sound-pad b{ font-size:12px; font-family:'AlphaOrbitron',sans-serif; letter-spacing:.05em; }
    .sound-pad span{ font-size:9.5px; color:#a1a1aa; margin-top:2px; }
    .audio-folder{ font-size:10px; color:#a1a1aa; border:1px dashed rgba(255,255,255,.15); border-radius:12px; padding:7px; text-align:center; }
    .library{ display:flex; flex-direction:column; gap:5px; max-height:180px; overflow:auto; }
    .library-item{ display:flex; align-items:center; gap:6px; background:rgba(255,255,255,.04); border:1px solid rgba(255,255,255,.09); border-radius:10px; padding:6px 8px; color:#eee; cursor:pointer; }
    .library-item.active{ border-color:rgba(52,211,153,.55); background:rgba(16,185,129,.16); }
    .library-item .name{ flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11px; }
    .library-item .mini{ width:26px; height:22px; padding:0; border-radius:7px; border:1px solid rgba(255,255,255,.15); background:#18181b; color:#fff; cursor:pointer; }
    .library-empty{ font-size:10.5px; color:#71717a; text-align:center; padding:8px; border:1px dashed rgba(255,255,255,.12); border-radius:10px; }

    .stutter-track{ width:100%; height:9px; border-radius:999px; background:#09090b; border:1px solid rgba(255,255,255,.12); overflow:hidden; }
    .stutter-fill{ width:0%; height:100%; background:linear-gradient(90deg,#a1a1aa,#ffffff,#34d399); transition:width 250ms ease; }
    .phase-box{ padding:7px 6px; border-radius:10px; border:1px solid rgba(255,255,255,.1); background:rgba(0,0,0,.45); color:#a1a1aa; font-size:10px; line-height:1.25; }
    .phase-box.active{ border-color:rgba(255,255,255,.65); background:rgba(255,255,255,.1); color:#fff; }
    .phase-box.done{ border-color:rgba(52,211,153,.65); background:rgba(6,78,59,.4); color:#d1fae5; }

    .about-logo{ display:block; width:84px; height:84px; margin:2px auto 4px; border-radius:50%; object-fit:cover; border:2px solid #34d399; box-shadow:0 0 18px rgba(16,185,129,.28); }
    .about-card .k{ font-size:10.5px; color:#a1a1aa; text-transform:uppercase; letter-spacing:.06em; margin-bottom:3px; }
    .about-card .v{ font-size:13px; color:#f4f4f5; font-weight:700; }
    .about-card a.v{ color:#6ee7b7; text-decoration:none; }
    .id-row{ display:flex; align-items:center; gap:6px; }
    .id-row .v{ font-family:ui-monospace,monospace; font-size:9.5px; font-weight:400; color:#d4d4d8; word-break:break-all; flex:1; line-height:1.5; }
    .id-copy{ padding:6px 10px; border-radius:10px; border:1px solid rgba(255,255,255,.15); background:rgba(255,255,255,.08); color:#f4f4f5; font-size:10.5px; font-weight:700; cursor:pointer; flex-shrink:0; }
    .status-pill{ display:inline-flex; align-items:center; gap:6px; font-size:12px; color:#6ee7b7; font-weight:700; }
    .status-pill .dot{ background:#34d399; }
    .footer{ padding:7px 12px; background:rgba(7,8,11,.92); border-top:1px solid rgba(255,255,255,.08); font-size:11px; color:#a1a1aa; text-align:center; flex-shrink:0; }
  `;

  // Page-level styles for the Black Screen Lock overlay and locked End Call button
  function ensurePageStyles() {
    if (document.getElementById("alpha-page-style")) return;
    const st = document.createElement("style");
    st.id = "alpha-page-style";
    st.textContent = `
      [data-alpha-end-locked="1"]{ outline:2.5px solid #fbbf24 !important; box-shadow:0 0 0 4px rgba(251,191,36,.32) !important; cursor:not-allowed !important; opacity:.72 !important; filter:grayscale(.25) !important; }
      #alpha-black-screen-lock{ position:fixed; inset:0; z-index:2147483647; background:#000; color:#a1a1aa; display:flex; flex-direction:column; align-items:center; justify-content:space-between; padding:52px 24px 46px; font-family:'AlphaRajdhani',system-ui,sans-serif; user-select:none; touch-action:none; }
      #alpha-black-screen-lock .alpha-bsl-clock{ font-family:'AlphaOrbitron',monospace; font-size:46px; font-weight:800; color:rgba(255,255,255,.55); letter-spacing:.08em; }
      #alpha-black-screen-lock .alpha-bsl-status{ margin-top:8px; font-size:12px; font-weight:700; letter-spacing:.14em; color:rgba(110,231,183,.65); text-transform:uppercase; text-align:center; }
      #alpha-black-screen-lock .alpha-bsl-sub{ margin-top:6px; font-size:11px; color:rgba(161,161,170,.58); text-align:center; }
      #alpha-black-screen-lock .alpha-bsl-unlock-box{ width:min(320px,88vw); padding:10px 14px; border-radius:999px; background:rgba(24,24,27,.85); border:1px solid rgba(255,255,255,.14); display:flex; flex-direction:column; align-items:center; gap:8px; }
      #alpha-black-screen-lock .alpha-bsl-slider{ -webkit-appearance:none; appearance:none; width:100%; height:30px; border-radius:999px; background:rgba(255,255,255,.06); outline:none; cursor:grab; }
      #alpha-black-screen-lock .alpha-bsl-slider::-webkit-slider-thumb{ -webkit-appearance:none; appearance:none; width:46px; height:28px; border-radius:999px; background:rgba(255,255,255,.78); border:1px solid rgba(255,255,255,.9); cursor:grab; }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  function build() {
    const host = document.createElement("div");
    host.id = "alpha-host";
    (document.body || document.documentElement).appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });
    const styleEl = document.createElement("style");
    styleEl.textContent = STYLE;
    shadow.appendChild(styleEl);

    const root = document.createElement("div");
    root.className = "panel-root closed";
    root.innerHTML = `
      <button class="bubble" id="bubble" type="button" title="ALPHA — tap to open"><img src="${LOGO_URL}" alt="Alpha"><span class="dot2"></span></button>
      <div class="card">
        <div class="header" id="dragHandle">
          <img src="${LOGO_URL}" alt="ALPHA">
          <div class="titles">
            <div class="wordmark">ALPHA</div>
            <div class="sub" id="statusSub">v9.3 \u00B7 Mic Boost</div>
          </div>
          <label class="switch" title="ALPHA on/off">
            <input type="checkbox" id="enableToggle" checked>
            <span class="st"></span>
          </label>
          <div class="icon-btn" id="closeBtn">\u2715</div>
        </div>
        <div class="tabs">
          <div class="tab active" data-tab="boost">BOOST</div>
          <div class="tab" data-tab="eq">EQ</div>
          <div class="tab" data-tab="gate">GATE</div>
          <div class="tab" data-tab="fx">FX</div>
          <div class="tab" data-tab="sound">SOUND</div>
          <div class="tab" data-tab="dominance">DOMINANCE</div>
          <div class="tab" data-tab="guard">CALL GUARD</div>
          <div class="tab" data-tab="about">ABOUT</div>
        </div>
        <div class="statusbar">
          <div class="status"><div class="dot" id="statusDot"></div><span id="statusText">Loaded \u2014 join a call to activate</span></div>
          <div class="meter"><div class="meter-fill" id="meterFill"></div></div>
        </div>
        <div class="body">

          <div class="panel active" data-panel="boost">
            <section class="glass">
              <div class="section-label">Presets</div>
              <div class="modes" id="modeGrid">
                <button data-mode="ALPHA" class="active"><img src="${chrome.runtime.getURL("icons/lion.svg")}" alt="">ALPHA</button>
                <button data-mode="GOD"><img src="${chrome.runtime.getURL("icons/crown.svg")}" alt="">GOD</button>
                <button data-mode="BEAST"><img src="${chrome.runtime.getURL("icons/wolf.svg")}" alt="">BEAST</button>
                <button data-mode="LORD"><img src="${chrome.runtime.getURL("icons/soldier.svg")}" alt="">LORD</button>
                <button data-mode="STUDIO" class="wide">\u{1F399} STUDIO \u00B7 Clean Best Mic</button>
              </div>
            </section>
            <section class="glass">
              <div class="section-label">Live Sound Graph</div>
              <div class="hint">Exactly what callers hear. Bars = tone (bass \u2192 treble), line = voice wave.</div>
              <canvas class="scope" id="scope" width="680" height="152"></canvas>
              <div class="lv3">
                <div class="lv">LEVEL<b id="lvlDb">-- dB</b></div>
                <div class="lv">PEAK<b id="peakDb">-- dB</b></div>
                <div class="lv">CLIP<b id="clipState">--</b></div>
              </div>
              <button class="test-btn" id="checkBtn">\u{1F39A} Run 5s Sound Check</button>
              <div class="check-out" id="checkOut" hidden></div>
            </section>
            <section class="glass">
              <div class="section-label">Gain</div>
              <div class="row">
                <label>Intensity <span class="val" id="gainVal">6/10</span></label>
                <input type="range" id="gain" min="0" max="10" step="1" value="10">
              </div>
              <div class="section-label">Volume Booster</div>
              <div class="hint">Multiplies the boosted mic signal further. Stacks with Intensity above \u2014 keep an eye on the meter, high values distort fast.</div>
              <div class="row">
                <label>Booster <span class="val" id="boosterVal">1x</span></label>
                <input type="range" id="booster" min="1" max="100" step="1" value="100">
              </div>
              <div class="toggle-row"><span>AUTO GAIN MAX</span>
                <label class="switch"><input type="checkbox" id="autoGainMax" checked><span class="st"></span></label>
              </div>
              <div class="toggle-row"><span>Disable Auto Gain (AGC)</span>
                <label class="switch"><input type="checkbox" id="agc" checked><span class="st"></span></label>
              </div>
              <div class="toggle-row"><span>Disable Noise Suppression</span>
                <label class="switch"><input type="checkbox" id="ns" checked><span class="st"></span></label>
              </div>
              <button class="test-btn" id="testBtn">\u{1F50A} Test My Mic</button>
            </section>
          </div>

          <div class="panel" data-panel="eq">
            <section class="glass">
              <div class="section-label">5-Band EQ (\u00B124dB)</div>
              <div class="eq-grid">
                <div class="eq-band"><input type="range" id="eq60" min="-24" max="24" step="1" value="-24" orient="vertical"><div class="lbl">60Hz</div><div class="v" id="eq60Val">0</div></div>
                <div class="eq-band"><input type="range" id="eq250" min="-24" max="24" step="1" value="-24" orient="vertical"><div class="lbl">250Hz</div><div class="v" id="eq250Val">0</div></div>
                <div class="eq-band"><input type="range" id="eq1k" min="-24" max="24" step="1" value="24" orient="vertical"><div class="lbl">1kHz</div><div class="v" id="eq1kVal">0</div></div>
                <div class="eq-band"><input type="range" id="eq4k" min="-24" max="24" step="1" value="-24" orient="vertical"><div class="lbl">4kHz</div><div class="v" id="eq4kVal">0</div></div>
                <div class="eq-band"><input type="range" id="eq12k" min="-24" max="24" step="1" value="-24" orient="vertical"><div class="lbl">12kHz</div><div class="v" id="eq12kVal">0</div></div>
              </div>
              <button class="reset-btn" id="eqResetBtn">Reset EQ</button>
            </section>
          </div>

          <div class="panel" data-panel="gate">
            <section class="glass">
              <div class="section-label">Noise Gate</div>
              <div class="toggle-row"><span>Enable Gate</span>
                <label class="switch"><input type="checkbox" id="gateEnabled"><span class="st"></span></label>
              </div>
              <div class="row">
                <label>Threshold <span class="val" id="gateThresholdVal">-50dB</span></label>
                <input type="range" id="gateThreshold" min="-70" max="-20" step="1" value="-20">
              </div>
            </section>
          </div>

          <div class="panel" data-panel="fx">
            <section class="glass">
              <div class="section-label">Heavy Sound</div>
              <div class="toggle-row"><span>Enable Heavy Sound</span>
                <label class="switch"><input type="checkbox" id="heavyEnabled" checked><span class="st"></span></label>
              </div>
              <div class="row">
                <label>Drive <span class="val" id="heavyDriveVal">40/100</span></label>
                <input type="range" id="heavyDrive" min="0" max="100" step="5" value="100">
              </div>
            </section>
            <section class="glass">
              <div class="section-label">Echo</div>
              <div class="toggle-row"><span>Enable Echo</span>
                <label class="switch"><input type="checkbox" id="echoEnabled"><span class="st"></span></label>
              </div>
              <div class="row">
                <label>Repeats <span class="val" id="echoRepeatsVal">0</span></label>
                <input type="range" id="echoRepeats" min="0" max="9" step="1" value="6">
              </div>
              <div class="hint">0 = no echo, 9 = max repeats at max volume.</div>
              <div class="row">
                <label>Delay <span class="val" id="echoDelayVal">260ms</span></label>
                <input type="range" id="echoDelay" min="50" max="600" step="10" value="250">
              </div>
            </section>
            <section class="glass">
              <div class="section-label">Voice Changer</div>
              <div class="voice-grid" id="voiceGrid">
                <button data-voice="Normal">Normal</button>
                <button data-voice="Male">Male</button>
                <button data-voice="Female">Female</button>
                <button data-voice="Deep">Deep</button>
                <button data-voice="Baby">Baby</button>
                <button data-voice="Chipmunk">Chipmunk</button>
                <button data-voice="Robot">Robot</button>
              </div>
              <div class="row">
                <label>Manual Pitch <span class="val" id="pitchSemitonesVal">-4 st</span></label>
                <input type="range" id="pitchSemitones" min="-24" max="24" step="1" value="0">
              </div>
            </section>
          </div>

          <div class="panel" data-panel="sound">
            <section class="glass">
              <div class="section-label">Song Player</div>
              <div class="hint">Independent player — main ALPHA switch is not required. Audio files are loaded from the extension AUDIO folder.</div>
              <div class="toggle-row"><span>SONG PLAYER ON</span>
                <label class="switch"><input type="checkbox" id="soundboardEnabled"><span class="st"></span></label>
              </div>
              <div class="toggle-row"><span>AUTO PLAY <small style="color:#a1a1aa">(instant)</small></span>
                <label class="switch"><input type="checkbox" id="soundAutoPlay"><span class="st"></span></label>
              </div>
              <div class="sound-grid" id="soundGrid">
                ${Array.from({length:8},(_,i)=>`<div class="sound-slot"><button class="sound-pad" data-slot="${i+1}"><b>S${i+1}</b><span>s${i+1}.mp3</span></button><label class="switch"><input type="checkbox" id="slot${i+1}"><span class="st"></span></label></div>`).join('')}
              </div>
              <div class="audio-folder">AUDIO/ &nbsp; s1.mp3 · s2.mp3 · s3.mp3 · s4.mp3 · s5.mp3 · s6.mp3 · s7.mp3 · s8.mp3</div>
              <div class="btn-row"><button class="stop" id="sbStopBtn">■ Stop</button></div>
              <div class="toggle-row"><span>Apply Voice FX to Sound</span>
                <label class="switch"><input type="checkbox" id="sbFxEnabled"><span class="st"></span></label>
              </div>
              <div class="row"><label>Sound Volume <span class="val" id="sbVolumeVal">100%</span></label><input type="range" id="sbVolume" min="0" max="200" step="5" value="100"></div>
            </section>
            <section class="glass">
              <div class="section-label">Record &amp; Save <span id="recTimer" class="mono" style="float:right;color:#fff">00:00</span></div>
              <div class="hint">Recordings are automatically saved and downloaded to your Downloads folder when recording stops.</div>
              <div class="btn-row"><button class="rec" id="recBtn">● Record</button><button id="recPlayBtn" disabled>▶ Play Last</button></div>
              <div class="btn-row"><button id="recSaveBtn" disabled>↓ Save to Downloads</button><button id="recStopBtn" disabled>■ Stop</button></div>
              <div id="recLibrary" class="library"></div>
            </section>
          </div>

          <!-- DOMINANCE (from ALPHA ULTRA board, page 2 — soundboard left out) -->
          <div class="panel" data-panel="dominance">
            <section class="glass">
              <div class="bevel">
                <div class="rowx">
                  <span>Master Inbound / Callers Volume</span>
                  <div style="display:flex;align-items:center;gap:6px;">
                    <strong id="val-in-vol" class="mono">100%</strong>
                    <button id="btn-mute-others" type="button" class="mini-btn">🔊 Mute Others</button>
                  </div>
                </div>
                <input id="inp-in-vol" type="range" min="0" max="100" value="100">
                <div class="card-sub">Tap Mute Others anytime to silence incoming callers while keeping your speech loud, or set 0–100%.</div>
              </div>
              <div class="rowx">
                <div>
                  <div class="card-title">Opposite Dominance &amp; Anti-Power-Mic</div>
                  <div class="card-sub">Live caller scan, auto counter-preset &amp; overpower</div>
                </div>
                <button id="btn-dom" type="button" class="btn active">ACTIVE</button>
              </div>
              <div id="dom-inner" style="display:flex;flex-direction:column;gap:9px;">
                <button id="btn-autoset" type="button" class="switch-card active">
                  <div class="switch-top"><span>Auto-Analyze Opposite &amp; Pick Best Preset</span><span id="st-autoset" class="mono">AUTO ON</span></div>
                  <div class="switch-sub">Scans callers' loudness, count &amp; frequencies (Bass/Mid/Scream) and lifts your voice presence above them</div>
                </button>
                <button id="btn-autoset-max" type="button" class="white-btn">⚡ Auto-Set Crowd Clear Power-Mic Override Now</button>
                <button id="btn-hunter" type="button" class="switch-card active">
                  <div class="switch-top"><span>Dynamic Gain Hunter</span><span id="st-hunter" class="mono">ARMED</span></div>
                  <div class="switch-sub">Raises your boost automatically when callers shout</div>
                </button>
                <button id="btn-duck" type="button" class="switch-card active">
                  <div class="switch-top"><span>Incoming Caller Ducking (Never Lowers Your Mic)</span><span id="st-duck" class="mono">92% CALLER DUCK</span></div>
                  <div class="switch-sub">Lowers callers by 92% while you talk, without reducing your voice</div>
                </button>
                <button id="btn-duck-hold" type="button" class="switch-card active">
                  <div class="switch-top"><span>Anti-Interrupt Caller Duck-Hold (1.35s)</span><span id="st-duck-hold" class="mono">1.35s HOLD</span></div>
                  <div class="switch-sub">Keeps callers ducked 1.35s between your breaths &amp; words so they can't jump in</div>
                </button>
                <button id="btn-raid" type="button" class="switch-card active">
                  <div class="switch-top"><span>Live Caller Raid Crusher</span><span id="st-raid" class="mono">LOCKED</span></div>
                  <div class="switch-sub">Caps loud power-mic callers so your voice stays on top</div>
                </button>
                <button id="btn-suppressor" type="button" class="switch-card">
                  <div class="switch-top"><span>Sonic Override Carrier (Lower Others)</span><span id="st-suppressor" class="mono">OFF</span></div>
                  <div class="switch-sub">68Hz + 2.85kHz + 4.9kHz pulsed carrier sent to callers only — silent to you</div>
                </button>
                <div class="bevel">
                  <div class="rowx"><span>Carrier Override Strength</span><strong id="val-suppressor-lvl" class="mono">85%</strong></div>
                  <input id="inp-suppressor-lvl" type="range" min="0" max="100" value="85">
                </div>
                <div class="bevel" style="padding:7px 10px;">
                  <div class="rowx"><span class="card-sub">LIVE AUTO COUNTER-PRESET</span><strong id="dom-preset" class="mono" style="color:#fcd34d;">STANDBY</strong></div>
                </div>
                <div class="grid-2">
                  <div class="bevel stat"><span class="card-sub">AUTO BOOST</span><strong id="dom-boost" class="mono">—</strong></div>
                  <div class="bevel stat"><span class="card-sub">VOICE PRESENCE</span><strong id="dom-voice" class="mono" style="color:#6ee7b7;">+0 dB</strong></div>
                  <div class="bevel stat"><span class="card-sub">CALLER DUCK</span><strong id="dom-duck" class="mono">0%</strong></div>
                  <div class="bevel stat"><span class="card-sub">EXACT CALLER SCAN</span><strong id="dom-scan" class="mono" style="color:#fbbf24;">0/0 Live</strong></div>
                </div>
              </div>
            </section>
            <section class="glass">
              <div class="rowx">
                <span class="card-title" style="font-size:11px;">Auto-Rejoin &amp; Call Drop Shield</span>
                <span id="rejoin-status" class="mono" style="font-size:10px;color:#6ee7b7;">Drop Shield Armed · Rejoins: 0</span>
              </div>
              <button id="btn-auto-rejoin" type="button" class="switch-card active">
                <div class="switch-top"><span>Auto-Rejoin Call on Unexpected Drop</span><span id="st-auto-rejoin" class="mono">ARMED</span></div>
                <div class="switch-sub">Clicks Rejoin / Return to Call on drops (ignores your own End Call)</div>
              </button>
              <button id="btn-alert-chime" type="button" class="switch-card active">
                <div class="switch-top"><span>Private Local Alert Chime (Drop / Rejoin / Mute)</span><span id="st-alert-chime" class="mono">CHIME ON</span></div>
                <div class="switch-sub">Short cue in your headset only — never sent to callers</div>
              </button>
            </section>
          </div>

          <!-- CALL GUARD (from ALPHA ULTRA board, page 3 — network boost left out) -->
          <div class="panel" data-panel="guard">
            <section class="glass">
              <div class="rowx">
                <div>
                  <div class="card-title">10s Stutter Auto-Fix</div>
                  <div class="card-sub">Background watchdog always on · Ctrl + Shift + F</div>
                </div>
                <button id="btn-stutter" type="button" class="white-btn" style="width:auto;">10s FIX STUTTER / LAG</button>
              </div>
              <div class="bevel">
                <div class="rowx" style="font-size:11px;">
                  <span id="stutter-phase-txt" style="color:#e4e4e7;">Background watchdog armed (always active)</span>
                  <span id="stutter-drift" class="mono" style="color:#fff;">Drift 0.12 ms</span>
                </div>
                <div class="stutter-track"><div id="stutter-bar" class="stutter-fill"></div></div>
                <div class="grid-3">
                  <div id="stutter-p1" class="phase-box">0s–3s · Flush delay buffer &amp; clock</div>
                  <div id="stutter-p2" class="phase-box">4s–7s · Re-lock jitter &amp; pacing</div>
                  <div id="stutter-p3" class="phase-box">8s–10s · Clock locked &amp; stable</div>
                </div>
              </div>
            </section>
            <section class="glass">
              <div class="card-title">Auto-Unmute, 😂 React &amp; Call Guards</div>
              <div class="btn-wrap">
                <button id="btn-unmute" type="button" class="btn active">Auto-Unmute: ON</button>
                <button id="btn-react" type="button" class="btn active">Auto-React 😂: ON</button>
                <button id="btn-auto-counter" type="button" class="btn active">Auto Counter SM.mp3: ON</button>
                <button id="btn-endcall-lock" type="button" class="btn">🔴 Lock End Call: OFF</button>
                <button id="btn-black-lock" type="button" class="btn">🌑 Black Screen Lock</button>
              </div>
              <div class="rowx" style="padding-top:6px;border-top:1px solid rgba(255,255,255,.1);">
                <span id="unmute-status" class="mono" style="font-size:10.5px;color:#a1a1aa;">Restorations: 0</span>
                <button id="btn-sim-mute" type="button" class="btn" style="padding:5px 9px;font-size:10.5px;">Simulate Mute Glitch</button>
              </div>
              <div class="card-sub">Counter sound: put your file at <b>counter/SM.mp3</b> inside the extension folder. Black Screen Lock: Alt + L.</div>
            </section>
            <section class="glass">
              <div class="rowx">
                <span class="card-title" style="font-size:11px;">WhatsApp Web Font Sync</span>
                <button id="btn-wafont" type="button" class="btn active">WA Font Sync: ON</button>
              </div>
              <div class="grid-2">
                <button type="button" class="chip active" data-wafont="rajdhani">Rajdhani + Orbitron</button>
                <button type="button" class="chip" data-wafont="orbitron">Full Orbitron</button>
              </div>
              <div class="card-sub">Changes the WhatsApp Web font only (other sites are left alone).</div>
            </section>
          </div>

          <div class="panel" data-panel="about">
            <section class="glass">
              <img class="about-logo" src="${LOGO_URL}" alt="Alpha">
              <div class="bevel about-card">
                <div class="k">License Status</div>
                <span class="status-pill"><span class="dot"></span>Approved</span>
              </div>
              <div class="bevel about-card">
                <div class="k">Owner \u00B7 Telegram</div>
                <a class="v" id="ownerTelegram" href="https://t.me/${OWNER_TELEGRAM.replace('@','')}" target="_blank" rel="noopener">${OWNER_TELEGRAM}</a>
              </div>
              <div class="bevel about-card">
                <div class="k">Your License / Token ID</div>
                <div class="id-row">
                  <div class="v" id="aboutTokenId">Loading\u2026</div>
                  <button class="id-copy" id="aboutCopyBtn">Copy</button>
                </div>
                <div class="hint" style="margin-top:4px;">Send this ID to the owner on Telegram for support, renewals or transfers.</div>
              </div>
              <div class="bevel about-card">
                <div class="k">Version</div>
                <div class="v" id="aboutVersion">ALPHA v9.2 LITE</div>
              </div>
            </section>
          </div>
        </div>
        <div class="footer" id="footerStatus">ALPHA v9.3 \u00B7 ${OWNER_TELEGRAM}</div>
      </div>
    `;
    shadow.appendChild(root);

    const $ = (sel) => shadow.querySelector(sel);
    let state = { soundboardEnabled: true, autoGainMax: false };
    let hydrating = false;
    let testOn = false;
    const cfg = (k) => (state[k] === undefined ? ULTRA_DEFAULTS[k] : state[k]);

    function setStatus(text) {
      const el = $("#statusText");
      if (el) el.textContent = text;
    }

    // Draggable header
    (function makeDraggable() {
      const handle = $("#dragHandle");
      let dragging = false, offX = 0, offY = 0;
      handle.addEventListener("pointerdown", (e) => {
        if (e.target.closest("input, label, .icon-btn")) return;
        dragging = true;
        offX = e.clientX - host.offsetLeft;
        offY = e.clientY - host.offsetTop;
        handle.setPointerCapture(e.pointerId);
      });
      handle.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        host.style.left = (e.clientX - offX) + "px";
        host.style.top = (e.clientY - offY) + "px";
        host.style.right = "auto";
      });
      handle.addEventListener("pointerup", () => { dragging = false; });
    })();

    // The level meter and graph only run while the panel is open and the tab is visible
    function syncMeter() {
      window.postMessage({ type: "ALPHA_METER", on: !root.classList.contains("closed") && !document.hidden }, "*");
    }
    document.addEventListener("visibilitychange", syncMeter);
    $("#bubble").addEventListener("click", () => { root.classList.remove("closed"); syncMeter(); });
    $("#closeBtn").addEventListener("click", () => { root.classList.add("closed"); syncMeter(); });

    // About tab: version + license/token id
    (function initAbout() {
      const versionEl = $("#aboutVersion");
      if (versionEl) {
        const m = chrome.runtime.getManifest();
        versionEl.textContent = "ALPHA " + (m.version_name || ("v" + m.version));
      }
      const idEl = $("#aboutTokenId");
      const copyBtn = $("#aboutCopyBtn");
      if (idEl) {
        chrome.runtime.sendMessage({ type: "JMB_GET_BUYER_ID" }, (res) => {
          idEl.textContent = (res && res.buyerUuid) || "unavailable";
        });
      }
      if (copyBtn) {
        copyBtn.addEventListener("click", () => {
          const text = idEl ? idEl.textContent : "";
          if (!text || text === "unavailable" || text === "Loading\u2026") return;
          navigator.clipboard.writeText(text).then(() => {
            copyBtn.textContent = "Copied";
            setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
          });
        });
      }
    })();

    shadow.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        shadow.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
        shadow.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
        tab.classList.add("active");
        shadow.querySelector(`.panel[data-panel="${tab.dataset.tab}"]`).classList.add("active");
      });
    });

    const DEFAULT_MODE = "ALPHA";
    let savedMode = DEFAULT_MODE;
    function pushState(patch) {
      state = Object.assign({}, state, patch);
      try { chrome.storage.local.set({ jmbState: state }); } catch (_) {}
      window.postMessage({ type: "ALPHA_SET_STATE", value: patch }, "*");
      syncUltraUi();
      applyWhatsAppFontSync();
    }

    function bindRange(id, key, fmt) {
      const input = $("#" + id), out = $("#" + id + "Val");
      input.addEventListener("input", () => {
        const v = parseFloat(input.value);
        if (out) out.textContent = fmt(v);
        if (!hydrating) pushState({ [key]: v });
      });
    }
    function bindToggle(id, key) {
      $("#" + id).addEventListener("change", (e) => { if (!hydrating) pushState({ [key]: e.target.checked }); });
    }

    // Boost
    bindRange("gain", "intensity", (v) => v.toFixed(0) + "/10");
    bindRange("booster", "boosterX", (v) => v.toFixed(0) + "x");
    bindToggle("agc", "disableAGC");
    bindToggle("autoGainMax", "autoGainMax");
    bindToggle("ns", "disableNS");
    shadow.querySelectorAll("#modeGrid button").forEach((btn) => {
      btn.addEventListener("click", () => {
        window.postMessage({ type: "ALPHA_APPLY_MODE", name: btn.dataset.mode }, "*");
        highlightMode(btn.dataset.mode);
        savedMode = btn.dataset.mode;
        try { chrome.storage.local.set({ jmbMode: savedMode }); } catch (_) {}
      });
    });
    function highlightMode(name) {
      shadow.querySelectorAll("#modeGrid button").forEach((b) => b.classList.toggle("active", b.dataset.mode === name));
    }

    // EQ
    ["eq60", "eq250", "eq1k", "eq4k", "eq12k"].forEach((id) => {
      bindRange(id, id, (v) => (v > 0 ? "+" : "") + v);
    });
    $("#eqResetBtn").addEventListener("click", () => {
      ["eq60", "eq250", "eq1k", "eq4k", "eq12k"].forEach((id) => { $("#" + id).value = 0; $("#" + id + "Val").textContent = "0"; });
      pushState({ eq60: 0, eq250: 0, eq1k: 0, eq4k: 0, eq12k: 0 });
    });

    // Gate
    bindToggle("gateEnabled", "gateEnabled");
    bindRange("gateThreshold", "gateThreshold", (v) => v + "dB");

    // FX — heavy / echo / voice
    bindToggle("heavyEnabled", "heavyEnabled");
    bindRange("heavyDrive", "heavyDrive", (v) => v.toFixed(0) + "/100");
    bindToggle("echoEnabled", "echoEnabled");
    bindRange("echoRepeats", "echoRepeats", (v) => v.toFixed(0));
    bindRange("echoDelay", "echoDelay", (v) => v.toFixed(0) + "ms");
    bindRange("pitchSemitones", "pitchSemitones", (v) => (v > 0 ? "+" : "") + v.toFixed(0) + " st");
    shadow.querySelectorAll("#voiceGrid button").forEach((btn) => {
      btn.addEventListener("click", () => {
        window.postMessage({ type: "ALPHA_APPLY_VOICE", name: btn.dataset.voice }, "*");
        highlightVoice(btn.dataset.voice);
      });
    });
    function highlightVoice(name) {
      shadow.querySelectorAll("#voiceGrid button").forEach((b) => b.classList.toggle("active", b.dataset.voice === name));
    }

    // Enable + test
    function setEnabledUi(on) {
      $("#statusSub").textContent = on ? "v9.3 \u00B7 Mic Boost" : "v9.3 \u00B7 Bypassed";
      root.classList.toggle("off", !on);
    }
    $("#enableToggle").addEventListener("change", (e) => {
      pushState({ enabled: e.target.checked });
      setEnabledUi(e.target.checked);
    });
    // Live graph (spectrum bars + voice wave) and 5s Sound Check
    const scope = $("#scope");
    const sctx = scope.getContext("2d");
    let clipUntil = 0, scopeIdle = false;
    function drawScope(bars, wave) {
      const W = scope.width, H = scope.height;
      sctx.clearRect(0, 0, W, H);
      if (bars) {
        const bw = W / bars.length;
        for (let i = 0; i < bars.length; i++) {
          const h = Math.max(2, (bars[i] / 255) * (H - 6));
          sctx.fillStyle = bars[i] > 235 ? "#fb7185" : bars[i] > 190 ? "#fbbf24" : "#10b981";
          sctx.fillRect(i * bw + 2, H - h, bw - 4, h);
        }
      }
      if (wave) {
        sctx.strokeStyle = "rgba(255,255,255,.85)";
        sctx.lineWidth = 2;
        sctx.beginPath();
        for (let i = 0; i < wave.length; i++) {
          const x = (i / (wave.length - 1)) * W, y = H / 2 - (wave[i] / 100) * (H / 2 - 4);
          if (i) sctx.lineTo(x, y); else sctx.moveTo(x, y);
        }
        sctx.stroke();
      }
    }
    function onLevel(msg) {
      $("#meterFill").style.width = msg.level + "%";
      if (msg.idle) {
        if (!scopeIdle) {
          scopeIdle = true;
          drawScope(null, null);
          $("#lvlDb").textContent = "-- dB"; $("#peakDb").textContent = "-- dB";
          $("#clipState").textContent = "--"; $("#clipState").classList.remove("bad");
        }
        return;
      }
      scopeIdle = false;
      if (!scope.offsetParent) return; // BOOST tab not showing: skip drawing
      drawScope(msg.bars, msg.wave);
      $("#lvlDb").textContent = (msg.rmsDb <= -85 ? "-\u221E" : msg.rmsDb) + " dB";
      $("#peakDb").textContent = (msg.peakDb <= -85 ? "-\u221E" : msg.peakDb) + " dB";
      if (msg.clip) clipUntil = Date.now() + 1200;
      const clipping = Date.now() < clipUntil;
      $("#clipState").textContent = clipping ? "CLIP!" : "OK";
      $("#clipState").classList.toggle("bad", clipping);
      $("#peakDb").classList.toggle("bad", msg.peakDb >= -1);
    }
    let checkTimer = null;
    $("#checkBtn").addEventListener("click", () => {
      if (checkTimer) return;
      window.postMessage({ type: "ALPHA_SOUND_CHECK" }, "*");
    });
    function onCheckStarted() {
      let left = 5;
      const btn = $("#checkBtn");
      btn.classList.add("on");
      btn.textContent = "\u{1F3A4} Speak now\u2026 " + left + "s";
      clearInterval(checkTimer);
      checkTimer = setInterval(() => {
        left -= 1;
        if (left > 0) btn.textContent = "\u{1F3A4} Speak now\u2026 " + left + "s";
      }, 1000);
    }
    function onCheckResult(msg) {
      clearInterval(checkTimer); checkTimer = null;
      const btn = $("#checkBtn");
      btn.classList.remove("on");
      btn.textContent = "\u{1F39A} Run 5s Sound Check";
      const out = $("#checkOut");
      out.hidden = false;
      if (msg.error) { out.className = "check-out bad"; out.innerHTML = '<div class="vd">CHECK FAILED</div>' + escapeHtml(msg.error); return; }
      out.className = "check-out" + (msg.verdict === "PERFECT" ? "" : " bad");
      out.innerHTML = '<div class="vd">' + escapeHtml(msg.verdict) + " \u00B7 " + msg.score + "/100</div>" + escapeHtml(msg.tip) +
        '<div class="nums">Voice ' + msg.voiceDb + " dB \u00B7 Noise " + msg.noiseDb + " dB \u00B7 Peak " + msg.peakDb + " dB \u00B7 Clip " + msg.clipPct + "%</div>";
    }

    $("#testBtn").addEventListener("click", () => {
      testOn = !testOn;
      $("#testBtn").classList.toggle("on", testOn);
      $("#testBtn").textContent = testOn ? "\u23F9 Stop Test" : "\u{1F50A} Test My Mic";
      window.postMessage({ type: testOn ? "ALPHA_START_TEST" : "ALPHA_STOP_TEST" }, "*");
    });

    // V9 Soundboard — fixed AUDIO/s1.mp3 ... AUDIO/s8.mp3 player
    let localAudio = null;
    let lastRecordingId = null;
    function blobToB64(blob){ return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = () => rej(r.error); r.readAsDataURL(blob); }); }
    function b64ToBlob(b64, type){ const bin = atob(b64); const u = new Uint8Array(bin.length); for(let i=0;i<bin.length;i++) u[i] = bin.charCodeAt(i); return new Blob([u], {type: type || "audio/webm"}); }
    async function sendStore(type, payload={}) {
      payload = Object.assign({}, payload);
      if (payload.blob instanceof Blob) { payload.mimeType = payload.blob.type || "audio/webm"; payload.b64 = await blobToB64(payload.blob); delete payload.blob; }
      const res = await new Promise(resolve => chrome.runtime.sendMessage(Object.assign({type}, payload), r => resolve(r || {})));
      if (res && res.b64) { res.blob = b64ToBlob(res.b64, res.type); delete res.b64; }
      return res || {};
    }
    function stopLocalAudio(){
      if(localAudio){ try{localAudio.pause(); localAudio.currentTime=0;}catch(_){} localAudio=null; }
      $('#sbStopBtn').disabled=true; $('#recStopBtn').disabled=true;
      shadow.querySelectorAll('.sound-pad').forEach(b=>b.classList.remove('active'));
    }
    let loadingSlot = 0;
    async function playSlot(n){
      if(!$('#soundboardEnabled').checked){ $('#statusText').textContent='Song Player OFF — turn ON its switch'; return; }
      if(!$('#slot'+n).checked){ $('#statusText').textContent='S'+n+' is OFF'; return; }
      try{
        loadingSlot=n;
        shadow.querySelectorAll('.sound-pad').forEach(b=>b.classList.remove('active'));
        const url=chrome.runtime.getURL('AUDIO/s'+n+'.mp3');
        const r=await fetch(url,{cache:'no-store'});
        if(!r.ok) throw new Error('HTTP '+r.status);
        const buf=await r.arrayBuffer();
        window.postMessage({type:'ALPHA_SB_LOAD',buffer:buf},'*');
        $('#statusText').textContent='Loading — S'+n;
      }catch(err){ $('#statusText').textContent='S'+n+' playback failed — check AUDIO/s'+n+'.mp3'; }
    }
    shadow.querySelectorAll('.sound-pad').forEach(btn=>btn.addEventListener('click',()=>{ const n=Number(btn.dataset.slot); playSlot(n); }));
    $('#soundboardEnabled').addEventListener('change',e=>pushState({soundboardEnabled:e.target.checked}));
    $('#soundAutoPlay').addEventListener('change',e=>pushState({soundAutoPlay:e.target.checked}));
    for(let i=1;i<=8;i++) $('#slot'+i).addEventListener('change',e=>pushState({['slot'+i]:e.target.checked}));
    $('#sbStopBtn').addEventListener('click',()=>{stopLocalAudio();window.postMessage({type:'ALPHA_SB_STOP'},'*');});
    bindToggle('sbFxEnabled','sbFxEnabled');
    bindRange('sbVolume','sbVolume',v=>v.toFixed(0)+'%');
    $('#sbVolume').addEventListener('input',e=>{if(!hydrating){pushState({sbVolume:parseFloat(e.target.value)/100});if(localAudio)localAudio.volume=Math.min(1,parseFloat(e.target.value)/100);}});

    // Recorder — reliable start/stop, timer, persistent library and Downloads copy
    let recording=false, recordingStartedAt=0, recordTimerId=null;
    function setRecTimer(ms){ const sec=Math.max(0,Math.floor(ms/1000)); $('#recTimer').textContent=String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0'); }
    function startRecTimer(){ recordingStartedAt=Date.now(); setRecTimer(0); clearInterval(recordTimerId); recordTimerId=setInterval(()=>setRecTimer(Date.now()-recordingStartedAt),250); }
    function stopRecTimer(){ clearInterval(recordTimerId); recordTimerId=null; }
    async function downloadRecording(id){
      const res=await sendStore('ALPHA_MEDIA_GET',{id}); if(!res.blob) return;
      const blob=res.blob instanceof Blob?res.blob:new Blob([res.blob],{type:res.type||'audio/webm'});
      const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download=(res.name||'alpha-v8.0-recording').replace(/[^a-z0-9 _.-]/gi,'_')+'.webm'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),3000);
    }
    function setRecordingUi(on){
      recording=on; $('#recBtn').classList.toggle('on',on); $('#recBtn').textContent=on?'■ Stop Recording':'● Record';
      $('#recStopBtn').disabled=!on; if(on) startRecTimer(); else stopRecTimer();
    }
    $('#recBtn').addEventListener('click',()=>{
      if(!recording){ setRecordingUi(true); window.postMessage({type:'ALPHA_REC_START'},'*'); }
      else { setRecordingUi(false); window.postMessage({type:'ALPHA_REC_STOP'},'*'); }
    });
    $('#recStopBtn').addEventListener('click',()=>{ if(recording){ setRecordingUi(false); window.postMessage({type:'ALPHA_REC_STOP'},'*'); } });
    $('#recPlayBtn').addEventListener('click',async()=>{
      if(!lastRecordingId)return;
      const res=await sendStore('ALPHA_MEDIA_GET',{id:lastRecordingId});
      if(res.blob){ stopLocalAudio(); const blob=res.blob instanceof Blob?res.blob:new Blob([res.blob],{type:res.type||'audio/webm'}); const url=URL.createObjectURL(blob); const a=new Audio(url); a.preload='auto'; a.volume=Math.min(1,Math.max(0,Number(state.sbVolume??1))); localAudio=a; a.onended=()=>{if(localAudio===a)localAudio=null; URL.revokeObjectURL(url);}; try{await a.play();}catch(e){$('#statusText').textContent='Recording playback blocked — tap Play again';} }
    });
    $('#recSaveBtn').addEventListener('click',()=>{if(lastRecordingId)downloadRecording(lastRecordingId);});
    async function refreshLibraries(){ const res=await sendStore('ALPHA_MEDIA_LIST'); const recs=(res.items||[]).filter(x=>x.kind==='recording'); const el=$('#recLibrary'); el.innerHTML=''; if(!recs.length){el.innerHTML='<div class="library-empty">No recordings yet</div>';return;} recs.sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)); recs.forEach(item=>{const row=document.createElement('div');row.className='library-item';row.innerHTML='<span class="name">'+escapeHtml(item.name)+'</span><button class="mini playMini">▶</button>';row.addEventListener('click',()=>{lastRecordingId=item.id;$('#recPlayBtn').disabled=false;$('#recSaveBtn').disabled=false;row.classList.add('active');});row.querySelector('.playMini').addEventListener('click',async e=>{e.stopPropagation();lastRecordingId=item.id;$('#recPlayBtn').disabled=false;$('#recSaveBtn').disabled=false;await $('#recPlayBtn').click();});el.appendChild(row);}); }    refreshLibraries();

    // =================================================================
    // ALPHA ULTRA board features — Dominance & Call Guard pages
    // =================================================================
    const flip = (k) => pushState({ [k]: !cfg(k) });
    function setCard(sel, on, stSel, onTxt, offTxt) {
      const el = $(sel);
      if (el) el.classList.toggle("active", !!on);
      const st = stSel ? $(stSel) : null;
      if (st) st.textContent = on ? onTxt : offTxt;
    }
    function syncUltraUi() {
      const muted = !!(cfg("incomingMuted") || cfg("incomingVolume") === 0);
      const vol = Number(cfg("incomingVolume"));
      if (shadow.activeElement !== $("#inp-in-vol")) $("#inp-in-vol").value = vol;
      $("#val-in-vol").textContent = muted ? "MUTED" : vol + "%";
      const mo = $("#btn-mute-others");
      mo.classList.toggle("active", muted);
      mo.textContent = muted ? "🔇 Unmute Others" : "🔊 Mute Others";

      const domOn = cfg("dominanceEnabled") !== false;
      const domBtn = $("#btn-dom");
      domBtn.classList.toggle("active", domOn);
      domBtn.textContent = domOn ? "ACTIVE" : "OFF";
      $("#dom-inner").style.opacity = domOn ? "1" : ".45";
      setCard("#btn-autoset", cfg("autoAnalyze"), "#st-autoset", "AUTO ON", "OFF");
      setCard("#btn-hunter", cfg("dynamicHunter"), "#st-hunter", "ARMED", "OFF");
      setCard("#btn-duck", cfg("autoDucking"), "#st-duck", "92% CALLER DUCK", "OFF");
      setCard("#btn-duck-hold", cfg("duckHoldLock"), "#st-duck-hold", "1.35s HOLD", "450ms");
      setCard("#btn-raid", cfg("raidCrusher"), "#st-raid", "LOCKED", "OFF");
      setCard("#btn-suppressor", cfg("suppressorEnabled"), "#st-suppressor", "ACTIVE", "OFF");
      const lvl = Number(cfg("suppressorLevel"));
      if (shadow.activeElement !== $("#inp-suppressor-lvl")) $("#inp-suppressor-lvl").value = lvl;
      $("#val-suppressor-lvl").textContent = lvl + "%";
      setCard("#btn-auto-rejoin", cfg("autoRejoinCall"), "#st-auto-rejoin", "ARMED", "OFF");
      setCard("#btn-alert-chime", cfg("muteAlertChime"), "#st-alert-chime", "CHIME ON", "OFF");

      const t = (on, a, b) => (on ? a : b);
      const u = $("#btn-unmute"); u.classList.toggle("active", !!cfg("antiMuteGuard")); u.textContent = t(cfg("antiMuteGuard"), "Auto-Unmute: ON", "Auto-Unmute: OFF");
      const r = $("#btn-react"); r.classList.toggle("active", !!cfg("autoReactOnMute")); r.textContent = t(cfg("autoReactOnMute"), "Auto-React 😂: ON", "Auto-React 😂: OFF");
      const c = $("#btn-auto-counter"); c.classList.toggle("active", !!cfg("autoCounterOnMute")); c.textContent = t(cfg("autoCounterOnMute"), "Auto Counter SM.mp3: ON", "Auto Counter SM.mp3: OFF");
      const e = $("#btn-endcall-lock"); e.classList.toggle("active", !!cfg("endCallLock")); e.textContent = t(cfg("endCallLock"), "🔒 End Call: LOCKED", "🔴 Lock End Call: OFF");
      const w = $("#btn-wafont"); w.classList.toggle("active", !!cfg("whatsappFontSync")); w.textContent = t(cfg("whatsappFontSync"), "WA Font Sync: ON", "WA Font Sync: OFF");
      shadow.querySelectorAll("[data-wafont]").forEach((b) => b.classList.toggle("active", b.dataset.wafont === cfg("whatsappFontStyle")));
    }

    $("#inp-in-vol").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      pushState({ incomingVolume: v, incomingMuted: v === 0 });
    });
    $("#btn-mute-others").addEventListener("click", () => {
      const muted = !!(cfg("incomingMuted") || cfg("incomingVolume") === 0);
      if (muted) {
        const v = cfg("incomingVolume") > 0 ? cfg("incomingVolume") : 100;
        pushState({ incomingMuted: false, incomingVolume: v });
        setStatus("🔊 Others Unmuted (" + v + "%)");
      } else {
        pushState({ incomingMuted: true });
        setStatus("🔇 Others Muted (Your Voice Priority Active)");
      }
    });
    $("#btn-dom").addEventListener("click", () => flip("dominanceEnabled"));
    $("#btn-autoset").addEventListener("click", () => flip("autoAnalyze"));
    $("#btn-autoset-max").addEventListener("click", () => {
      window.postMessage({ type: "ALPHA_APPLY_MODE", name: "LORD" }, "*");
      highlightMode("LORD");
      pushState({ enabled: true, dominanceEnabled: true, autoAnalyze: true, dynamicHunter: true, raidCrusher: true, autoDucking: true, duckHoldLock: true });
      $("#enableToggle").checked = true; setEnabledUi(true);
      setStatus("⚡ Crowd Clear Power-Mic Override applied (LORD + full dominance)");
    });
    $("#btn-hunter").addEventListener("click", () => flip("dynamicHunter"));
    $("#btn-duck").addEventListener("click", () => flip("autoDucking"));
    $("#btn-duck-hold").addEventListener("click", () => flip("duckHoldLock"));
    $("#btn-raid").addEventListener("click", () => flip("raidCrusher"));
    $("#btn-suppressor").addEventListener("click", () => flip("suppressorEnabled"));
    $("#inp-suppressor-lvl").addEventListener("input", (e) => pushState({ suppressorLevel: Number(e.target.value) }));
    $("#btn-auto-rejoin").addEventListener("click", () => flip("autoRejoinCall"));
    $("#btn-alert-chime").addEventListener("click", () => flip("muteAlertChime"));

    $("#btn-stutter").addEventListener("click", () => window.postMessage({ type: "ALPHA_FIX_STUTTER" }, "*"));
    $("#btn-unmute").addEventListener("click", () => flip("antiMuteGuard"));
    $("#btn-react").addEventListener("click", () => flip("autoReactOnMute"));
    $("#btn-auto-counter").addEventListener("click", () => flip("autoCounterOnMute"));
    $("#btn-endcall-lock").addEventListener("click", () => {
      const next = !cfg("endCallLock");
      pushState({ endCallLock: next });
      setStatus(next ? "🔒 End Call button LOCKED (turn OFF to hang up)" : "🔓 End Call button unlocked");
    });
    $("#btn-black-lock").addEventListener("click", () => toggleBlackScreenLock(true));
    $("#btn-sim-mute").addEventListener("click", () => window.postMessage({ type: "ALPHA_SIM_MUTE" }, "*"));
    $("#btn-wafont").addEventListener("click", () => flip("whatsappFontSync"));
    shadow.querySelectorAll("[data-wafont]").forEach((b) => b.addEventListener("click", () => pushState({ whatsappFontSync: true, whatsappFontStyle: b.dataset.wafont })));

    // ---------- WhatsApp Web font sync (only on web.whatsapp.com) ----------
    function applyWhatsAppFontSync() {
      if (!IS_WHATSAPP) return;
      const existing = document.getElementById("alpha-wa-font-style");
      if (state.enabled === false || cfg("whatsappFontSync") === false) { if (existing) existing.remove(); return; }
      const bodyFont = cfg("whatsappFontStyle") === "orbitron" ? "'AlphaOrbitron', 'AlphaRajdhani', sans-serif" : "'AlphaRajdhani', system-ui, sans-serif";
      const css = `
        html, body, #app, #app *:not(code):not(pre):not([data-icon]):not([data-icon] *):not(svg):not(svg *) { font-family: ${bodyFont} !important; letter-spacing: 0.015em; }
        #app header span[title], #app h1, #app h2 { font-family: 'AlphaOrbitron', 'AlphaRajdhani', sans-serif !important; }
      `;
      if (existing) existing.textContent = css;
      else { const el = document.createElement("style"); el.id = "alpha-wa-font-style"; el.textContent = css; (document.head || document.documentElement).appendChild(el); }
    }

    // ---------- Black Screen Lock (Alt + L) ----------
    let blackLockOverlay = null, blackLockTimer = null;
    const lockTime = () => { const d = new Date(); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
    function toggleBlackScreenLock(force) {
      const shouldLock = typeof force === "boolean" ? force : !blackLockOverlay;
      if (!shouldLock) {
        if (blackLockTimer) { clearInterval(blackLockTimer); blackLockTimer = null; }
        if (blackLockOverlay) { blackLockOverlay.remove(); blackLockOverlay = null; }
        setStatus("Screen Unlocked");
        return;
      }
      if (blackLockOverlay) return;
      ensurePageStyles();
      const ov = document.createElement("div");
      ov.id = "alpha-black-screen-lock";
      ov.innerHTML =
        '<div style="display:flex;flex-direction:column;align-items:center;margin-top:24px;">' +
          '<div class="alpha-bsl-clock">' + lockTime() + '</div>' +
          '<div class="alpha-bsl-status">AUTO-PLAY ACTIVE · CALL &amp; TOUCH LOCKED</div>' +
          '<div class="alpha-bsl-sub">' + (cfg("endCallLock") ? "🔴 End Call Locked · " : "") + 'Boost, songs &amp; Auto-Unmute keep running · Alt+L</div>' +
        '</div>' +
        '<div class="alpha-bsl-unlock-box">' +
          '<div style="font-size:11px;font-weight:700;letter-spacing:0.08em;color:rgba(255,255,255,0.52);text-transform:uppercase;">Slide → to Unlock Screen</div>' +
          '<input class="alpha-bsl-slider" type="range" min="0" max="100" value="0" />' +
        '</div>';
      const stopTouch = (e) => {
        if (e.target && e.target.classList && e.target.classList.contains("alpha-bsl-slider")) return;
        e.preventDefault(); e.stopPropagation();
      };
      ov.addEventListener("click", stopTouch, true);
      ov.addEventListener("pointerdown", stopTouch, true);
      ov.addEventListener("touchstart", stopTouch, { capture: true, passive: false });
      document.body.appendChild(ov);
      blackLockOverlay = ov;
      const slider = ov.querySelector(".alpha-bsl-slider");
      slider.addEventListener("input", () => { if (Number(slider.value) >= 85) toggleBlackScreenLock(false); });
      const reset = () => { if (blackLockOverlay && Number(slider.value) < 85) slider.value = "0"; };
      slider.addEventListener("change", reset);
      slider.addEventListener("pointerup", reset);
      slider.addEventListener("touchend", reset);
      blackLockTimer = setInterval(() => { const clk = ov.querySelector(".alpha-bsl-clock"); if (clk) clk.textContent = lockTime(); }, 5000);
      setStatus("🌑 Black Screen Lock active (slide to unlock)");
    }
    window.addEventListener("keydown", (e) => {
      if (CALL_SITE && e.altKey && !e.ctrlKey && !e.metaKey && String(e.key || "").toLowerCase() === "l") {
        e.preventDefault();
        toggleBlackScreenLock();
      }
    }, true);

    // ---------- Call guards on the page: End Call lock, Auto-Unmute click, 😂 React, Auto-Rejoin ----------
    const isOurs = (el) => !!el && (host.contains(el) || el === host || (blackLockOverlay && blackLockOverlay.contains(el)));
    function isVisibleDomEl(el) {
      if (!el || !el.isConnected || isOurs(el)) return false;
      try {
        const s = window.getComputedStyle(el);
        if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return false;
        const r = el.getBoundingClientRect();
        return r.width > 4 && r.height > 4;
      } catch (_) { return false; }
    }
    function simulateSafeClick(target) {
      if (!target) return false;
      const btn = target.closest('button, [role="button"], [role="option"], [role="menuitem"], [tabindex]') || target;
      try {
        const r = btn.getBoundingClientRect();
        const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
        const p = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1, isPrimary: true, pointerId: 1, pointerType: "mouse" };
        const m = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1 };
        btn.dispatchEvent(new PointerEvent("pointerover", p)); btn.dispatchEvent(new MouseEvent("mouseover", m));
        btn.dispatchEvent(new PointerEvent("pointerdown", p)); btn.dispatchEvent(new MouseEvent("mousedown", m));
        btn.dispatchEvent(new PointerEvent("pointerup", p)); btn.dispatchEvent(new MouseEvent("mouseup", m));
      } catch (_) {}
      if (typeof btn.click === "function") { btn.click(); return true; }
      return false;
    }
    const END_CALL_SEL =
      'button[aria-label*="End call" i], [role="button"][aria-label*="End call" i], ' +
      'button[aria-label*="Leave call" i], [role="button"][aria-label*="Leave call" i], ' +
      'button[aria-label*="Hang up" i], [role="button"][aria-label*="Hang up" i], ' +
      'button[aria-label*="Disconnect" i], [role="button"][aria-label*="Disconnect" i], ' +
      '[data-icon="call-end"], [data-icon="end-call"], [data-icon="call-hangup"], [data-testid*="end-call" i], [data-testid*="call-end" i]';
    function isEndCallControl(target) {
      if (!target || typeof target.closest !== "function" || isOurs(target)) return null;
      const matched = target.closest(END_CALL_SEL);
      if (matched) return matched.closest('button, [role="button"]') || matched;
      const btn = target.closest('button, [role="button"]');
      if (btn && !isOurs(btn)) {
        try {
          const mm = (window.getComputedStyle(btn).backgroundColor || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
          if (mm) {
            const rr = +mm[1], gg = +mm[2], bb = +mm[3];
            const lbl = (btn.getAttribute("aria-label") || "").toLowerCase();
            if (rr > 180 && gg < 85 && bb < 85 && (lbl.includes("call") || lbl.includes("end") || lbl.includes("leave") || btn.querySelector("svg, [data-icon]"))) {
              if (!lbl.includes("mute") && !lbl.includes("video") && !lbl.includes("camera") && !lbl.includes("record")) return btn;
            }
          }
        } catch (_) {}
      }
      return null;
    }
    function getActiveCallRoot() {
      const anchors = Array.from(document.querySelectorAll(
        'button[aria-label*="End call" i], [role="button"][aria-label*="End call" i], button[aria-label*="Leave call" i], ' +
        '[role="button"][aria-label*="Leave call" i], button[aria-label*="Hang up" i], [data-icon="call-end"], [data-icon="end-call"], [data-icon="call-hangup"], ' +
        'button[aria-label*="Mute" i]:not([aria-label*="notification" i]):not([aria-label*="chat" i]):not([aria-label*="channel" i]), ' +
        'button[aria-label*="Unmute" i]:not([aria-label*="notification" i]):not([aria-label*="chat" i]):not([aria-label*="channel" i])'
      )).filter(isVisibleDomEl);
      for (const a of anchors) {
        const dlg = a.closest('[role="dialog"], [data-testid*="call" i], .popup-group-video');
        if (dlg && isVisibleDomEl(dlg)) return dlg;
        let cur = a.parentElement;
        for (let d = 0; d < 7 && cur && cur !== document.body && cur !== document.documentElement; d++) {
          if (cur.id === "main" || cur.id === "pane-side") break;
          const n = cur.querySelectorAll('button, [role="button"]').length;
          if (n >= 2 && n <= 16) return cur;
          cur = cur.parentElement;
        }
      }
      return null;
    }

    if (CALL_SITE) {
      ensurePageStyles();
      const blockEndCall = (e) => {
        if (!cfg("endCallLock")) return;
        if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
        if (isEndCallControl(e.target)) {
          e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
          setStatus('🔒 End Call LOCKED! Turn OFF "Lock End Call" to hang up.');
        }
      };
      ["pointerdown", "mousedown", "mouseup", "click", "touchstart", "touchend", "keydown"].forEach((n) => window.addEventListener(n, blockEndCall, true));
      setInterval(() => {
        const locked = !!cfg("endCallLock");
        document.querySelectorAll('[data-alpha-end-locked="1"]').forEach((el) => { if (!locked || !isEndCallControl(el)) el.removeAttribute("data-alpha-end-locked"); });
        if (!locked) return;
        document.querySelectorAll(END_CALL_SEL).forEach((el) => {
          const b = el.closest('button, [role="button"]') || el;
          if (b && !isOurs(b)) b.setAttribute("data-alpha-end-locked", "1");
        });
      }, 500);
    }

    // 😂 Auto-React
    let lastReactTs = 0, reactBusy = false, reactTimers = [];
    function clickEmojiInDom(emoji) {
      const strong = ["😂", "🤣", "1f602", "tears of joy", "joy"];
      const soft = ["laugh", "lol", "funny", "haha"];
      const callRoot = getActiveCallRoot();
      const forbidden = (el) => {
        if (!el || isOurs(el)) return true;
        if (el.closest('input, textarea, [contenteditable="true"], [data-icon="reactions-plus"], [data-icon="emoji-panel"], [data-icon="smiley"], [aria-label*="Search emoji" i], [aria-label*="More emoji" i], [aria-label*="More reaction" i], [aria-label*="All emoji" i], [aria-label*="Open emoji" i]')) return true;
        if ((!callRoot || !callRoot.contains(el)) && el.closest('#main, #pane-side, [data-testid="conversation-panel-messages"], [data-testid="chat-list"], [data-testid="msg-container"], [data-id], [role="row"]')) return true;
        return false;
      };
      const compact = (b) => {
        if (!b || !isVisibleDomEl(b) || forbidden(b)) return false;
        const r = b.getBoundingClientRect();
        return r.width >= 16 && r.width <= 130 && r.height >= 16 && r.height <= 130;
      };
      const sig = (el) => [el.textContent, el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("alt"), el.getAttribute("data-emoji"), el.getAttribute("data-icon"), el.getAttribute("data-plain-text"), el.getAttribute("data-testid")].filter(Boolean).join(" ").toLowerCase();
      const matches = (b) => {
        if (!compact(b)) return false;
        const inTray = !!((callRoot && callRoot.contains(b)) || b.closest('[data-testid*="reaction" i], [class*="reaction" i], [role="toolbar"], [role="dialog"], [role="menu"]'));
        for (const n of [b, ...b.querySelectorAll("img, span, svg, [data-emoji], [data-icon], [data-plain-text], [alt]")]) {
          const s = sig(n);
          if (!s) continue;
          if (s.includes(emoji) || strong.some((a) => s.includes(a))) return true;
          if (inTray && soft.some((a) => s.includes(a))) return true;
        }
        return false;
      };
      const roots = [...(callRoot ? [callRoot] : []), ...Array.from(document.querySelectorAll('[data-testid*="reaction" i], [class*="reaction" i], [role="dialog"], [role="toolbar"], [role="menu"]')).filter(isVisibleDomEl)];
      const q = 'button, [role="button"], [role="option"], [role="menuitem"], [tabindex="0"]';
      for (const r of roots) for (const b of r.querySelectorAll(q)) if (matches(b)) return simulateSafeClick(b);
      for (const b of document.querySelectorAll(q)) if (matches(b)) return simulateSafeClick(b);
      return false;
    }
    function findReactionTrigger() {
      const callRoot = getActiveCallRoot();
      const ok = (el, allowSmile) => {
        const b = el.closest('button, [role="button"]') || el;
        if (!isVisibleDomEl(b)) return false;
        if (b.closest('[data-icon="reactions-plus"], [data-icon="emoji-panel"], #pane-side, [data-testid="conversation-compose-box-input"]')) return false;
        if (!callRoot && b.closest("#main")) return false;
        const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.getAttribute("title") || "") + " " + (b.getAttribute("data-testid") || "")).toLowerCase();
        const icon = (b.getAttribute("data-icon") || (b.querySelector("[data-icon]")?.getAttribute("data-icon") || "")).toLowerCase();
        if (["more", "search", "keyboard", "mute", "end call", "leave call", "hang up", "camera", "video", "screen", "share", "speaker", "audio", "participant"].some((w) => lbl.includes(w))) return false;
        if (icon === "reactions-plus" || icon === "emoji-panel") return false;
        if (!allowSmile && icon === "smiley") return false;
        return true;
      };
      if (callRoot) {
        const f = Array.from(callRoot.querySelectorAll('button[aria-label*="Reaction" i], [role="button"][aria-label*="Reaction" i], button[aria-label*="React" i], [role="button"][aria-label*="React" i], button[aria-label*="Emoji" i], [role="button"][aria-label*="Emoji" i], button[title*="React" i], button[title*="Emoji" i], [data-icon*="reaction" i], [data-icon*="mood" i], [data-icon*="smile" i], [data-testid*="reaction" i]')).find((el) => ok(el, true));
        if (f) return f.closest('button, [role="button"]') || f;
      }
      const g = Array.from(document.querySelectorAll('button[aria-label*="Reaction" i], [role="button"][aria-label*="Reaction" i], button[aria-label*="Send react" i], [role="button"][aria-label*="Send react" i], [data-icon="reactions"], [data-icon="call-reactions"], [data-icon="emoji-reactions"], [data-icon*="wds-ic-mood" i]')).find((el) => ok(el, false));
      return g ? (g.closest('button, [role="button"]') || g) : null;
    }
    function triggerAutoReaction() {
      if (!CALL_SITE || cfg("autoReactOnMute") === false) return;
      const emoji = "😂";
      if (Date.now() - lastReactTs < 900 || reactBusy) return;
      if (clickEmojiInDom(emoji)) { lastReactTs = Date.now(); return; }
      const trig = findReactionTrigger();
      if (!trig) return;
      reactBusy = true;
      simulateSafeClick(trig);
      [35, 95, 180, 300, 460].forEach((ms, i, arr) => {
        reactTimers.push(setTimeout(() => {
          if (clickEmojiInDom(emoji)) { lastReactTs = Date.now(); reactTimers.forEach(clearTimeout); reactTimers = []; reactBusy = false; }
          else if (i === arr.length - 1) reactBusy = false;
        }, ms));
      });
    }

    // Auto-Unmute: click the site's own Unmute button when someone mutes you
    function findDomUnmuteButton() {
      const primary = document.querySelector(
        'button[aria-label*="Unmute" i]:not([aria-label*="notification" i]):not([aria-label*="chat" i]):not([aria-label*="channel" i]):not([aria-label*="participant" i]):not([aria-label*="all" i]), ' +
        '[role="button"][aria-label*="Unmute" i]:not([aria-label*="notification" i]):not([aria-label*="chat" i]):not([aria-label*="channel" i]):not([aria-label*="participant" i]):not([aria-label*="all" i]), ' +
        'button.btn-mute.muted, .popup-group-video button[class*="mute"].muted'
      );
      if (primary && isVisibleDomEl(primary)) return primary;
      const callRoot = getActiveCallRoot();
      if (callRoot) {
        const off = callRoot.querySelector('[data-icon="mic-off"], [data-icon="mic-muted"], [data-icon="call-mic-off"], [data-icon="wds-ic-mic-off"], [data-icon*="mic-slash" i]');
        const b = off && off.closest('button, [role="button"]');
        if (b && isVisibleDomEl(b)) {
          const lbl = (b.getAttribute("aria-label") || "").toLowerCase();
          if (!lbl.includes("participant") && !lbl.includes("all")) return b;
        }
      }
      return null;
    }
    let lastUnmuteClickTs = 0, lastChimeTs = 0;
    function checkAndClickUnmute() {
      if (!CALL_SITE || cfg("antiMuteGuard") === false) return;
      const now = Date.now();
      if (now - lastUnmuteClickTs < 350) return;
      const btn = findDomUnmuteButton();
      if (!btn) return;
      lastUnmuteClickTs = now;
      simulateSafeClick(btn);
      window.postMessage({ type: "ALPHA_COUNTER_TRIGGER" }, "*");
      if (cfg("muteAlertChime") !== false && now - lastChimeTs > 800) {
        lastChimeTs = now;
        window.postMessage({ type: "ALPHA_CHIME", kind: "mute" }, "*");
      }
      setStatus(cfg("autoReactOnMute") !== false ? "Auto-Unmuted + 😂 Reacted!" : "Auto-Unmute Guard Activated");
      triggerAutoReaction();
    }
    if (CALL_SITE) {
      let pending = false;
      new MutationObserver(() => {
        if (cfg("antiMuteGuard") === false || pending) return;
        pending = true;
        setTimeout(() => { pending = false; checkAndClickUnmute(); }, 40);
      }).observe(document.body || document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-label", "class", "data-icon", "title"] });
      setInterval(checkAndClickUnmute, 300);
    }

    // Auto-Rejoin & call-drop shield
    let manualEndTs = 0, wasInCall = false, dropTs = 0, rejoinTries = 0, lastRejoinTs = 0, rejoinTotal = 0;
    function findRejoinButton() {
      for (const b of Array.from(document.querySelectorAll('button, [role="button"], a[role="button"]')).filter(isVisibleDomEl)) {
        const txt = ((b.textContent || "") + " " + (b.getAttribute("aria-label") || "") + " " + (b.getAttribute("title") || "")).trim().toLowerCase();
        if (!txt || ["mute", "video", "delete", "block", "report"].some((w) => txt.includes(w))) continue;
        if (txt.includes("rejoin") || txt.includes("return to call") || txt.includes("click to join") || txt.includes("join call") || txt === "join" || txt.includes("call back")) return b;
      }
      return null;
    }
    if (CALL_SITE) {
      window.addEventListener("pointerdown", (e) => {
        if (cfg("endCallLock")) return;
        if (isEndCallControl(e.target)) { manualEndTs = Date.now(); dropTs = 0; }
      }, true);
      setInterval(() => {
        const now = Date.now();
        const rej = $("#rejoin-status");
        const armed = state.enabled !== false && cfg("autoRejoinCall") !== false;
        if (getActiveCallRoot()) {
          wasInCall = true; dropTs = 0; rejoinTries = 0;
          if (rej) rej.textContent = armed ? "Call Active · Shield Armed · Rejoins: " + rejoinTotal : "Drop Shield Off · Rejoins: " + rejoinTotal;
          return;
        }
        if (wasInCall) {
          wasInCall = false;
          if (now - manualEndTs > 14000) {
            dropTs = now; rejoinTries = 0;
            if (state.enabled !== false) window.postMessage({ type: "ALPHA_CHIME", kind: "drop" }, "*");
            if (rej) rej.textContent = "Unexpected Drop Detected! Watching Rejoin...";
          }
        }
        if (dropTs > 0) {
          if (now - dropTs > 35000 || rejoinTries >= 3) { dropTs = 0; return; }
          if (armed && now - lastRejoinTs > 4500) {
            const b = findRejoinButton();
            if (b) {
              lastRejoinTs = now; rejoinTries += 1; rejoinTotal += 1;
              simulateSafeClick(b);
              window.postMessage({ type: "ALPHA_CHIME", kind: "rejoin" }, "*");
              if (rej) rej.textContent = "Auto-Rejoined Call (" + rejoinTotal + ")!";
              setStatus("🔁 Auto-Rejoin triggered on unexpected call drop!");
            }
          }
        }
      }, 600);
    }

    // Hydrate UI from saved state
    function hydrate() {
      hydrating = true;
      const gain = state.intensity ?? 6;
      $("#gain").value = gain; $("#gainVal").textContent = gain.toFixed(0) + "/10";
      const booster = state.boosterX ?? 1;
      $("#booster").value = booster; $("#boosterVal").textContent = booster.toFixed(0) + "x";
      $("#agc").checked = state.disableAGC ?? true;
      $("#autoGainMax").checked = state.autoGainMax ?? false;
      $("#ns").checked = state.disableNS ?? false;

      ["eq60", "eq250", "eq1k", "eq4k", "eq12k"].forEach((id) => {
        const v = state[id] ?? 0;
        $("#" + id).value = v; $("#" + id + "Val").textContent = (v > 0 ? "+" : "") + v;
      });

      $("#gateEnabled").checked = state.gateEnabled ?? false;
      const gt = state.gateThreshold ?? -50;
      $("#gateThreshold").value = gt; $("#gateThresholdVal").textContent = gt + "dB";

      $("#heavyEnabled").checked = state.heavyEnabled ?? true;
      const hd = state.heavyDrive ?? 40;
      $("#heavyDrive").value = hd; $("#heavyDriveVal").textContent = hd.toFixed(0) + "/100";

      $("#echoEnabled").checked = state.echoEnabled ?? false;
      const er = state.echoRepeats ?? 0;
      $("#echoRepeats").value = er; $("#echoRepeatsVal").textContent = er.toFixed(0);
      const ed = state.echoDelay ?? 260;
      $("#echoDelay").value = ed; $("#echoDelayVal").textContent = ed.toFixed(0) + "ms";

      const ps = state.pitchSemitones ?? -4;
      $("#pitchSemitones").value = ps; $("#pitchSemitonesVal").textContent = (ps > 0 ? "+" : "") + ps.toFixed(0) + " st";
      if (state.voicePreset) highlightVoice(state.voicePreset);

      $("#sbFxEnabled").checked = state.sbFxEnabled ?? false;
      $("#soundboardEnabled").checked = state.soundboardEnabled ?? true;
      const sbv = Math.round((state.sbVolume ?? 1) * 100);
      $("#sbVolume").value = sbv; $("#sbVolumeVal").textContent = sbv + "%";
      $("#soundAutoPlay").checked = state.soundAutoPlay ?? false;
      for(let i=1;i<=8;i++) $("#slot"+i).checked = state["slot"+i] ?? false;

      $("#enableToggle").checked = state.enabled ?? true;
      setEnabledUi(state.enabled ?? true);
      if (state.mode) highlightMode(state.mode);
      syncUltraUi();
      applyWhatsAppFontSync();
      hydrating = false;
    }

    // Saved values for the merged features survive reloads: send them to the engine
    let savedUltra = {};
    function sendEngineInit() {
      window.postMessage({ type: "ALPHA_INIT_URLS", smUrl: chrome.runtime.getURL("counter/SM.mp3"), baseUrl: chrome.runtime.getURL("") }, "*");
      if (Object.keys(savedUltra).length) window.postMessage({ type: "ALPHA_SET_STATE", value: savedUltra }, "*");
      // The preset picked last time comes back after a reload
      if (savedMode && savedMode !== "ALPHA") window.postMessage({ type: "ALPHA_APPLY_MODE", name: savedMode }, "*");
      syncMeter();
      window.postMessage({ type: "ALPHA_PING" }, "*");
      window.postMessage({ type: "ALPHA_GET_STATE" }, "*");
    }

    try {
      chrome.storage.local.get(["jmbState", "jmbMode"], (res) => {
        state = (res && res.jmbState) || {};
        savedMode = (res && res.jmbMode) || DEFAULT_MODE;
        savedUltra = {};
        ULTRA_KEYS.forEach((k) => { savedUltra[k] = state[k] === undefined ? ULTRA_DEFAULTS[k] : state[k]; });
        state = Object.assign({}, state, savedUltra);
        hydrate();
        sendEngineInit();
      });
    } catch (_) { hydrate(); }

    // Engine -> panel messages
    let stutterActive = false;
    window.addEventListener("message", (ev) => {
      if (ev.source !== window || !ev.data) return;
      const msg = ev.data;

      if (msg.type === "ALPHA_LEVEL") {
        onLevel(msg);
      } else if (msg.type === "ALPHA_CHECK_STARTED") {
        onCheckStarted();
      } else if (msg.type === "ALPHA_CHECK_RESULT") {
        onCheckResult(msg);
      } else if (msg.type === "ALPHA_ENGINE_READY") {
        sendEngineInit();
      } else if (msg.type === "ALPHA_PONG") {
        if (msg.hooked) {
          $("#statusDot").classList.remove("error"); $("#statusDot").classList.add("active");
          $("#statusText").textContent = "Live \u2014 boost active";
        } else {
          $("#statusText").textContent = "Loaded \u2014 join a call to activate";
        }
      } else if (msg.type === "ALPHA_HOOKED") {
        $("#statusDot").classList.remove("error"); $("#statusDot").classList.add("active");
        $("#statusText").textContent = "Live \u2014 boost active";
      } else if (msg.type === "ALPHA_ERROR") {
        if(recording){ setRecordingUi(false); }
        $("#statusDot").classList.add("error");
        $("#statusText").textContent = "Error: " + msg.message;
      } else if (msg.type === "ALPHA_STATE_SYNC") {
        state = msg.value; hydrate();
      } else if (msg.type === "ALPHA_SB_LOADED") {
        if (loadingSlot) {
          const n = loadingSlot;
          loadingSlot = 0;
          shadow.querySelector('.sound-pad[data-slot="'+n+'"]').classList.add('active');
          window.postMessage({type:'ALPHA_SB_PLAY'},'*');
          $("#statusText").textContent = 'Playing — S' + n;
          $("#sbStopBtn").disabled = false;
        }
      } else if (msg.type === "ALPHA_SB_PLAYING") {
        $("#sbStopBtn").disabled = false;
      } else if (msg.type === "ALPHA_SB_ENDED") {
        $("#sbStopBtn").disabled = true;
      } else if (msg.type === "ALPHA_REC_STARTED") {
        setRecordingUi(true);
        $("#statusText").textContent = "Recording…";
      } else if (msg.type === "ALPHA_REC_DONE") {
        setRecordingUi(false);
        const id = "recording_" + Date.now();
        sendStore("ALPHA_MEDIA_SAVE", {id, kind:"recording", name:"ALPHA V9.0 Recording " + new Date().toLocaleString(), type:msg.blob?.type || "audio/webm", blob:msg.blob}).then(async (res) => {
          if(!res.ok){ $("#statusText").textContent='Recording save failed'; return; }
          lastRecordingId=id; $("#recPlayBtn").disabled=false; $("#recSaveBtn").disabled=false;
          $("#statusText").textContent='Recording saved';
          await downloadRecording(id); refreshLibraries();
        });

      // ----- merged ALPHA ULTRA features -----
      } else if (msg.type === "ALPHA_STATUS") {
        setStatus(msg.text);
      } else if (msg.type === "ALPHA_DOM_STATS") {
        $("#dom-preset").textContent = msg.preset;
        $("#dom-boost").textContent = msg.autoMax
          ? "AUTO MAX ×" + Number(msg.hunter || 1).toFixed(1)
          : Number(msg.boost || 0).toLocaleString() + "x";
        $("#dom-voice").textContent = "+" + (msg.presence || 0) + " dB";
        $("#dom-duck").textContent = msg.duckPct ? "-" + msg.duckPct + "%" : "0%";
        $("#dom-scan").textContent = (msg.speaking || 0) + "/" + (msg.callers || 0) + " Live";
      } else if (msg.type === "ALPHA_ANTI_MUTE_TRIGGERED") {
        $("#unmute-status").textContent = "Restorations: " + msg.count;
        setStatus("🎙 Auto-Unmute restored your mic (" + msg.count + ")");
        triggerAutoReaction();
      } else if (msg.type === "ALPHA_DRIFT") {
        if (!stutterActive) $("#stutter-drift").textContent = "Drift " + Number(msg.driftMs || 0).toFixed(2) + " ms";
      } else if (msg.type === "ALPHA_STUTTER_STATUS") {
        const active = !!msg.active;
        stutterActive = active;
        const secs = msg.secondsLeft;
        const elapsed = active && typeof secs === "number" ? 10 - secs : 0;
        const phase = active ? (msg.phase || 1) : 0;
        setStatus(msg.label);
        $("#btn-stutter").textContent = active && typeof secs === "number" ? "RE-SYNCING (" + secs + "s)" : "10s FIX STUTTER / LAG";
        $("#stutter-phase-txt").textContent = msg.label || "Background watchdog armed (always active)";
        $("#stutter-drift").textContent = active && typeof secs === "number" ? elapsed + "s / 10s" : "Drift " + Number(msg.driftMs ?? 0.12).toFixed(2) + " ms";
        $("#stutter-bar").style.width = active ? (elapsed / 10) * 100 + "%" : "0%";
        $("#stutter-p1").classList.toggle("active", phase === 1);
        $("#stutter-p2").classList.toggle("active", phase === 2);
        $("#stutter-p3").classList.toggle("active", phase === 3 && active);
        $("#stutter-p3").classList.toggle("done", phase === 3 && active);
      }
    });

    window.postMessage({ type: "ALPHA_PING" }, "*");

    try {
      chrome.runtime.onMessage.addListener((msg) => {
        if (msg && msg.type === "JMB_TOGGLE_PANEL") { root.classList.toggle("closed"); syncMeter(); }
      });
    } catch (_) {}
  }

  build();
})();
