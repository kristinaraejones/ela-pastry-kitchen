// Lightweight sound effects: every sound is synthesized with the Web Audio
// API (oscillators and a little filtered noise), so there are no audio
// files to load or cache. One shared AudioContext, created lazily on first
// use, so iPad Safari unlocks it from the first tap.
//
// The on/off setting is stored on its own (not in progress.js), so
// "Reset progress" doesn't also un-mute the game. Spoken spelling words use
// speech synthesis, not this layer, and are never muted by it.

const SOUND_KEY = "root-and-bloom-case-files:sound";

let ctx = null;
let soundOn = loadSoundSetting();

function loadSoundSetting() {
  try {
    return localStorage.getItem(SOUND_KEY) !== "off";
  } catch {
    return true;
  }
}

export function isSoundOn() {
  return soundOn;
}

export function setSoundOn(on) {
  soundOn = Boolean(on);
  try {
    localStorage.setItem(SOUND_KEY, soundOn ? "on" : "off");
  } catch {
    // Setting just won't persist this session.
  }
}

function audio() {
  if (!soundOn) return null;
  try {
    if (!ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      ctx = new Ctx();
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

/** One enveloped oscillator note. `glideTo` bends the pitch over the note. */
function tone(ac, { freq, start = 0, dur = 0.15, type = "sine", vol = 0.15, glideTo = null }) {
  const t = ac.currentTime + start;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain);
  gain.connect(ac.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

/** A short burst of band-passed white noise (scratches, thud texture). */
function noise(ac, { start = 0, dur = 0.08, freq = 2000, q = 1, vol = 0.12 }) {
  const t = ac.currentTime + start;
  const length = Math.max(1, Math.floor(ac.sampleRate * dur));
  const buffer = ac.createBuffer(1, length, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const filter = ac.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = freq;
  filter.Q.value = q;
  const gain = ac.createGain();
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(ac.destination);
  src.start(t);
  src.stop(t + dur);
}

const SOUNDS = {
  // Correct answer: a small bell (fundamental plus a bright partial).
  correct(ac) {
    tone(ac, { freq: 880, dur: 0.6, vol: 0.14 });
    tone(ac, { freq: 1760, dur: 0.35, vol: 0.05 });
  },
  // Wrong answer: a soft low buzz — noticeable, not harsh.
  wrong(ac) {
    tone(ac, { freq: 140, dur: 0.28, type: "square", vol: 0.05, glideTo: 110 });
  },
  // Notebook mark: a pencil scratch.
  mark(ac) {
    noise(ac, { dur: 0.07, freq: 3200, q: 0.8, vol: 0.1 });
  },
  // Clue stamped onto the board: a low thud.
  stamp(ac) {
    tone(ac, { freq: 140, dur: 0.22, vol: 0.25, glideTo: 50 });
    noise(ac, { dur: 0.05, freq: 600, q: 0.7, vol: 0.12 });
  },
  // Kitchen Rush countdown tick (last 10 seconds).
  tick(ac) {
    tone(ac, { freq: 1200, dur: 0.04, type: "square", vol: 0.04 });
  },
  // Recipe step moved into a new spot.
  blip(ac) {
    tone(ac, { freq: 660, dur: 0.08, vol: 0.09, glideTo: 880 });
  },
  // Case solved: a short ascending fanfare ending on a held chord.
  win(ac) {
    const notes = [392, 523.25, 659.25, 783.99];
    notes.forEach((freq, i) => tone(ac, { freq, start: i * 0.12, dur: 0.16, type: "triangle", vol: 0.14 }));
    [523.25, 659.25, 1046.5].forEach((freq) =>
      tone(ac, { freq, start: notes.length * 0.12, dur: 0.7, type: "triangle", vol: 0.1 })
    );
  },
  // Wrong accusation: a gentle two-note "that's okay", not a buzzer.
  miss(ac) {
    tone(ac, { freq: 392, dur: 0.18, vol: 0.1 });
    tone(ac, { freq: 349.23, start: 0.18, dur: 0.22, vol: 0.1 });
  },
  // Hot streak: a quick rising arpeggio.
  streak(ac) {
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((freq, i) =>
      tone(ac, { freq, start: i * 0.06, dur: 0.12, vol: 0.1 })
    );
  },
};

/** Plays a named effect (see SOUNDS). Silent, never throws, when sound is
 * off or Web Audio is unavailable. */
export function play(name) {
  const ac = audio();
  if (!ac || !SOUNDS[name]) return;
  try {
    SOUNDS[name](ac);
  } catch {
    // A sound effect failing should never break gameplay.
  }
}
