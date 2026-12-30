// Shared edit timeline for the v2 reel. Loaded as a classic script by the stage page and
// imported for its side effect by mixaudio.mjs, so picture and sound use the same beat grids.
(function () {
  const SONGS = {
    1: { title: 'I Gotta Feeling', artist: 'The Black Eyed Peas', length: 289, bpm: 128.1, bpmText: '128.1', badge: '128', key: 'G major', code: '9B', conf: 0.64, slug: 'i-gotta-feeling', tile: '#2c6e8e', motif: 'rings' },
    2: { title: 'Fireball', artist: 'Pitbull', length: 235, bpm: 123.0, bpmText: '123.0', badge: '123', key: 'F major', code: '7B', conf: 0.84, slug: 'fireball', tile: '#b8432c', motif: 'sun' },
    3: { title: 'Timber', artist: 'Pitbull, Kesha', length: 204, bpm: 129.9, bpmText: '129.9', badge: '130', key: 'B major', code: '1B', conf: 0.77, slug: 'timber', tile: '#3e7a4c', motif: 'stripes' },
    4: { title: 'Temperature', artist: 'Sean Paul', length: 216, bpm: 62.5, bpmText: '62.5', badge: '63', key: 'A♯ major', code: '6B', conf: 0.47, slug: 'temperature', tile: '#9c3d6a', motif: 'grid' },
  };
  // src = source position (s) of beat 0 in the song file; beats on the song's own grid
  const SEGS = [
    { id: 'A', song: 1, bpm: 128.1, src: 130.94, beats: 16 },
    { id: 'B', song: 2, bpm: 123.0, src: 93.72, beats: 8 },
    { id: 'C', song: 3, bpm: 129.9, src: 35.86, beats: 8 },
    { id: 'D', song: 4, bpm: 125.0, src: 77.12, beats: 8 },
    { id: 'E', song: 4, bpm: 125.0, src: null, beats: 8 },
  ];
  let t = 0;
  for (const s of SEGS) {
    s.P = 60 / s.bpm;
    s.start = t;
    t += s.beats * s.P;
    s.end = t;
  }
  const D = SEGS[3], E = SEGS[4];
  E.src = D.src + D.beats * D.P; // Temperature keeps playing under the outro
  const at = (id, beat) => { const s = SEGS.find((x) => x.id === id); return s.start + beat * s.P; };
  const CLICKS = [at('A', 6), at('B', 0), at('B', 3), at('C', 0), at('C', 3), at('D', 0), at('D', 3), at('D', 5)];
  globalThis.TIMELINE = { SONGS, SEGS, DURATION: t, CLICKS, at, FPS: 30 };
})();
