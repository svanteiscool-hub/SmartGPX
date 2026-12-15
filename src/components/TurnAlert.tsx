import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import type { TurnHint } from '../types';
import {
  formatTurnDirection,
  turnAlertFillRatio,
} from '../lib/turnDetection';
import leftTurn from '../assets/turn/left.png';
import rightTurn from '../assets/turn/right.png';
import turnAround from '../assets/turn/turn-around.png';
import turnAroundSound from '../assets/turn-around-notification.mp3';
import { playAppSound } from '../lib/appSounds';

interface TurnAlertProps {
  hint: TurnHint | null;
}

function turnIconSrc(direction: TurnHint['direction']): string {
  switch (direction) {
    case 'left':
      return leftTurn;
    case 'right':
      return rightTurn;
    case 'turn-around':
      return turnAround;
  }
}

export function TurnAlert({ hint }: TurnAlertProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastPlayedTurnRef = useRef<number | null>(null);

  useEffect(() => {
    audioRef.current = new Audio(turnAroundSound);
    audioRef.current.preload = 'auto';
  }, []);

  useEffect(() => {
    if (!hint || hint.direction !== 'turn-around') return;
    if (lastPlayedTurnRef.current === hint.index) return;

    lastPlayedTurnRef.current = hint.index;
    const audio = audioRef.current;
    if (!audio) return;

    playAppSound(audio);
  }, [hint]);

  if (!hint) return null;

  const label = formatTurnDirection(hint);
  const isTurnaround = hint.direction === 'turn-around';
  const fillPercent = turnAlertFillRatio(hint.distanceFromProgress) * 100;

  return (
    <div
      className={`turn-alert ${isTurnaround ? 'turn-alert-around' : ''}`}
      style={{ '--turn-fill': `${fillPercent}%` } as CSSProperties}
      role="status"
      aria-label={label}
    >
      <div className="turn-alert-fill" aria-hidden="true" />
      <div className="turn-alert-content">
        <img
          className="turn-arrow-img"
          src={turnIconSrc(hint.direction)}
          alt=""
          aria-hidden="true"
        />
        <span className="turn-label">{label}</span>
      </div>
    </div>
  );
}
