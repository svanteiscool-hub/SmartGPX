import { useEffect, useRef } from 'react';
import wrongTurnIcon from '../assets/wrong-turn.png';
import wrongTurnSound from '../assets/wrong-turn-alarm.mp3';
import { playAppSound } from '../lib/appSounds';

interface WrongTurnAlertProps {
  active: boolean;
}

export function WrongTurnAlert({ active }: WrongTurnAlertProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playedForEpisodeRef = useRef(false);

  useEffect(() => {
    const audio = new Audio(wrongTurnSound);
    audio.preload = 'auto';
    audioRef.current = audio;

    return () => {
      audio.pause();
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!active) {
      playedForEpisodeRef.current = false;
      return;
    }

    if (playedForEpisodeRef.current) return;

    playedForEpisodeRef.current = true;
    const audio = audioRef.current;
    if (!audio) return;

    playAppSound(audio);
  }, [active]);

  if (!active) return null;

  return (
    <div className="wrong-turn-alert" role="alert">
      <img
        className="wrong-turn-alert-icon"
        src={wrongTurnIcon}
        alt=""
        aria-hidden="true"
      />
      <span className="wrong-turn-alert-label">Wrong turn</span>
    </div>
  );
}
