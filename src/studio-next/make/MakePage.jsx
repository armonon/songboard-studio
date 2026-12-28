// Make with its sound: what a route shows. The bench (main.jsx) shows the same.
import { useEffect, useState } from 'react';
import { MakeScreen } from './MakeScreen.jsx';
import { createInstrumentSound } from './sound.js';
import { W } from '../shell/words.js';

export default function MakePage({ onSound, onChange }) {
  const [sound, setSound] = useState(null);
  const [problem, setProblem] = useState(null);
  useEffect(() => {
    let context = null;
    let gone = false;
    (async () => {
      try {
        context = new AudioContext({ latencyHint: 'interactive' });
        const made = await createInstrumentSound(context);
        if (!gone) setSound(made);
      } catch (error) {
        console.error(error);
        if (!gone) setProblem(W.soundFailed);
      }
    })();
    return () => {
      gone = true;
      context?.close();
    };
  }, []);
  useEffect(() => onSound?.(sound), [onSound, sound]);
  return <MakeScreen sound={sound} problem={problem} onChange={onChange} />;
}
