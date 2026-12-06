Alpha Discord (Firefox engine / GeckoView) - Discord only, ALPHA Discord Mic Studio extension built in.
Build: push all files (keep .github) to GitHub -> Actions -> Build APK -> download artifact.
First run: allow Microphone + Camera.
App icon + launch screen = Alpha Mic Seller logo (res/mipmap-*, res/drawable-nodpi/splash_logo.png).
Extension: app/src/main/assets/alpha-ext (Firefox MV3). Songs: AUDIO/s1.mp3 ... s8.mp3.

v9.2 changes
- Song + voice now meet on one mix bus with a limiter (only active while a song plays) - no more clipping when mic and full-scale song add up.
- "Duck song while I talk" switch (Song tab, ON by default): song drops ~50% while you speak, comes back after.
- Song is decoded as mono (half the RAM) - the bundled s1.mp3 is 11 min, ~250 MB when decoded as stereo.
- Audio context uses "balanced" latency = fewer dropouts on phones.
- Fixed: tapping a pad while another is playing made the new song impossible to stop.
- Panel layout lock: lock icon in the header (locked by default). Position is saved, panel always stays on screen, fixed height on every tab.
