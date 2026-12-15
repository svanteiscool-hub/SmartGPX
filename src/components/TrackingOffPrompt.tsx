import trackButtonIcon from '../assets/track-button.png';

interface TrackingOffPromptProps {
  onTurnOn: () => void;
}

export function TrackingOffPrompt({ onTurnOn }: TrackingOffPromptProps) {
  return (
    <button
      type="button"
      className="track-again-btn"
      onClick={onTurnOn}
      aria-label="Track again"
    >
      <span className="track-again-btn-inner">
        <img
          src={trackButtonIcon}
          alt=""
          className="track-again-btn-image"
          aria-hidden="true"
        />
      </span>
    </button>
  );
}
