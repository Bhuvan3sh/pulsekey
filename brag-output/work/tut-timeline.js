// Shared timeline for the install-tutorial reel (128 BPM grid, beats counted from frame 0).
// Loaded by stage/tut.html and imported by synth-tut.mjs.
(function () {
  const BPM = 128, BEAT = 60 / BPM;
  const STEPS = [
    { id: 'T', from: 0, to: 4 },     // title
    { id: 'S1', from: 4, to: 8 },    // download the ZIP
    { id: 'S2', from: 8, to: 12 },   // unzip
    { id: 'S3', from: 12, to: 20 },  // open the extensions page
    { id: 'S4', from: 20, to: 24 },  // developer mode on
    { id: 'S5', from: 24, to: 32 },  // load unpacked, pick the folder
    { id: 'S6', from: 32, to: 40 },  // pin it
    { id: 'S7', from: 40, to: 48 },  // play music, click
    { id: 'O', from: 48, to: 52 },   // outro
  ];
  const CLICKS = [7, 9, 10, 13, 16, 22, 25, 27, 29, 33, 35, 42]; // beats
  const URL = 'chrome://extensions';
  const TYPE_FROM = 13.4, TYPE_TO = 15.6; // beats over which the URL is typed
  const typeTimes = [...URL].map((_, i) => (TYPE_FROM + (i / (URL.length - 1)) * (TYPE_TO - TYPE_FROM)) * BEAT);
  globalThis.TUT = { BPM, BEAT, STEPS, CLICKS, URL, TYPE_FROM, TYPE_TO, typeTimes, DURATION: 52 * BEAT, FPS: 30 };
})();
