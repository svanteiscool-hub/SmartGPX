import type { RouteStop } from '../types';
import stopArrivalSound from '../assets/stop-arrival-notification.mp3';
import starIcon from '../assets/star.png';
import checkmarkIcon from '../assets/checkmark.png';
import exitIcon from '../assets/exit.png';
import { playStopArrivalSound } from '../lib/appSounds';
import { useEffect, useRef } from 'react';

interface StopArrivalAlertProps {
  stop: RouteStop;
  onDone: () => void;
  onDismiss: () => void;
  /** When false, skip the arrival sound (manual star tap). */
  playSound?: boolean;
}

export function StopArrivalAlert({
  stop,
  onDone,
  onDismiss,
  playSound = true,
}: StopArrivalAlertProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastPlayedStopRef = useRef<string | null>(null);

  useEffect(() => {
    audioRef.current = new Audio(stopArrivalSound);
    audioRef.current.preload = 'auto';
  }, []);

  useEffect(() => {
    if (!playSound) return;
    if (lastPlayedStopRef.current === stop.id) return;

    lastPlayedStopRef.current = stop.id;
    const audio = audioRef.current;
    if (!audio) return;

    playStopArrivalSound(audio);
  }, [stop.id, playSound]);

  return (
    <div className="stop-star-interaction" role="alert">
      <div className="stop-star-interaction-info stop-star-interaction-info--arrival">
        <img
          className="stop-star-interaction-icon"
          src={starIcon}
          alt=""
          aria-hidden="true"
        />
        <span className="stop-star-interaction-label">{stop.name}</span>
      </div>
      <div className="stop-star-interaction-actions">
        <button
          type="button"
          className="icon-action-btn icon-action-btn-sm icon-action-btn-check"
          onClick={onDone}
          aria-label={`Mark stop ${stop.name} as done`}
        >
          <img src={checkmarkIcon} alt="" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-action-btn icon-action-btn-sm icon-action-btn-exit"
          onClick={onDismiss}
          aria-label="Dismiss stop notification"
        >
          <img src={exitIcon} alt="" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
