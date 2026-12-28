// The guitar Sounds: each is a whole chain for a Guitar (or Bass) track. The take under it is
// recorded dry, so a Sound can be changed, or any effect in it edited, after the take.
//
// Pedals are the Mix screen's own effects (Clean up is the gate, Squash the compressor, Tone
// the EQ, Echo, Reverb); only Amp is new. Nothing here was listened to: the settings are a
// starting point that needs ears.
export const SOUNDS = {
  clean: {
    word: 'soundClean',
    name: 'Clean',
    kind: 'guitar',
    chain: [
      { fx: 'cleanUp', values: { cutRumble: 1, gate: 1, startsAt: -60 } },
      { fx: 'squash', values: { startsAt: -20, ratio: 3, attack: 15, release: 160 } },
      { fx: 'amp', values: { amp: 0, gain: 4, bass: 5, middle: 5, treble: 6, bright: 6 } },
      { fx: 'cabinet', values: { cabinet: 0 } },
      { fx: 'reverb', values: { amount: 14, length: 1.4 } },
    ],
  },
  crunch: {
    word: 'soundCrunch',
    name: 'Crunch',
    kind: 'guitar',
    chain: [
      { fx: 'cleanUp', values: { cutRumble: 1, gate: 1, startsAt: -55 } },
      { fx: 'amp', values: { amp: 1, gain: 5, bass: 5, middle: 6, treble: 6, bright: 5 } },
      { fx: 'cabinet', values: { cabinet: 1 } },
      { fx: 'reverb', values: { amount: 12, length: 1.2 } },
    ],
  },
  lead: {
    word: 'soundLead',
    name: 'Lead',
    kind: 'guitar',
    chain: [
      { fx: 'cleanUp', values: { cutRumble: 1, gate: 1, startsAt: -50 } },
      // A push in the middle in front of the amp, the job a boost pedal does.
      { fx: 'tone', values: { low: -3, mid: 5, midAt: 800, high: 0 } },
      { fx: 'amp', values: { amp: 2, gain: 6, bass: 4, middle: 7, treble: 6, bright: 5 } },
      { fx: 'cabinet', values: { cabinet: 2 } },
      { fx: 'echo', values: { amount: 16, division: 3, repeats: 3 } },
      { fx: 'reverb', values: { amount: 14, length: 1.6 } },
    ],
  },
  bass: {
    word: 'soundBass',
    name: 'Bass',
    kind: 'bass',
    chain: [
      { fx: 'squash', values: { startsAt: -22, ratio: 4, attack: 20, release: 180 } },
      { fx: 'amp', values: { amp: 3, gain: 4, bass: 6, middle: 5, treble: 4, bright: 4 } },
      { fx: 'cabinet', values: { cabinet: 3 } },
    ],
  },
};

export const SOUND_ORDER = ['clean', 'crunch', 'lead', 'bass'];

/** The Sound a new track of this kind starts with. */
export const firstSound = (kind) => (kind === 'bass' ? 'bass' : 'clean');
