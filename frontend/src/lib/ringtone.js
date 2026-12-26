// BubbleTalk's own ringtone, synthesized so there is no audio file to load or license.
const LOOP_SECONDS = 3.2;
const NOTES = [
  [0, 587.33], [0.16, 739.99], [0.32, 880], [0.48, 1174.66],
  [0.9, 880], [1.06, 1174.66], [1.22, 1479.98],
];

let context = null;
let buffer = null;

function getContext() {
  const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!context && AudioContextClass) context = new AudioContextClass();
  return context;
}

function getBuffer() {
  if (buffer) return buffer;
  const rate = context.sampleRate;
  buffer = context.createBuffer(1, Math.floor(LOOP_SECONDS * rate), rate);
  const samples = buffer.getChannelData(0);
  for (const [start, frequency] of NOTES) {
    const first = Math.floor(start * rate);
    const length = Math.min(Math.floor(0.7 * rate), samples.length - first);
    for (let i = 0; i < length; i += 1) {
      const time = i / rate;
      const envelope = Math.min(1, time / 0.008) * Math.exp(-6 * time);
      const tone = Math.sin(2 * Math.PI * frequency * time) + 0.3 * Math.sin(4 * Math.PI * frequency * time);
      samples[first + i] += 0.2 * envelope * tone;
    }
  }
  return buffer;
}

// Browsers keep audio silent until the user has interacted with the page.
export const unlockAudio = () => getContext()?.resume().catch(() => {});

export const isAudioUnlocked = () => context?.state === "running";

export function onAudioUnlocked(callback, signal) {
  getContext()?.addEventListener("statechange", () => { if (isAudioUnlocked()) callback(); }, { signal });
}

// A looping buffer keeps ringing in background tabs, where timers are throttled.
export function startRingtone() {
  const source = context.createBufferSource();
  source.buffer = getBuffer();
  source.loop = true;
  source.connect(context.destination);
  source.start();
  return () => {
    source.stop();
    source.disconnect();
  };
}
