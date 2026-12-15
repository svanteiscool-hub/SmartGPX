import turnOnIcon from '../assets/turn-on.png';
import exitIcon from '../assets/exit.png';
import starIcon from '../assets/star.png';

interface StopTurnOnPromptProps {
  stopName: string;
  onTurnOn: () => void;
  onCancel: () => void;
}

/** Shown when the user taps a dull (visited) stop star once. */
export function StopTurnOnPrompt({
  stopName,
  onTurnOn,
  onCancel,
}: StopTurnOnPromptProps) {
  return (
    <div className="stop-star-interaction" role="dialog" aria-label={`Turn on stop ${stopName}`}>
      <div className="stop-star-interaction-info stop-star-interaction-info--turn-on">
        <img
          className="stop-star-interaction-icon"
          src={starIcon}
          alt=""
          aria-hidden="true"
        />
        <span className="stop-star-interaction-label">{stopName}</span>
      </div>
      <div className="stop-star-interaction-actions">
        <button
          type="button"
          className="pill-action-btn pill-action-btn-turn-on"
          onClick={onTurnOn}
          aria-label={`Turn on stop ${stopName}`}
        >
          <img src={turnOnIcon} alt="" className="pill-action-btn-image" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-action-btn icon-action-btn-sm icon-action-btn-exit"
          onClick={onCancel}
          aria-label="Cancel"
        >
          <img src={exitIcon} alt="" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
