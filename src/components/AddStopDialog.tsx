import type { FormEvent } from 'react';

interface AddStopDialogProps {
  open: boolean;
  onCancel: () => void;
  onSave: (name: string) => void;
}

export function AddStopDialog({ open, onCancel, onSave }: AddStopDialogProps) {
  if (!open) return null;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.namedItem('stopName') as HTMLInputElement;
    const name = input.value.trim();
    if (!name) return;
    onSave(name);
  };

  return (
    <div className="add-stop-dialog-backdrop" role="presentation">
      <form
        className="add-stop-dialog"
        role="dialog"
        aria-labelledby="add-stop-title"
        onSubmit={handleSubmit}
      >
        <h2 id="add-stop-title" className="add-stop-dialog-title">
          Name this stop
        </h2>
        <p className="add-stop-dialog-hint">
          The marker will stay on the map and you will get a notification when you arrive.
        </p>
        <input
          className="add-stop-dialog-input"
          type="text"
          name="stopName"
          placeholder="Stop name"
          maxLength={80}
          autoFocus
          required
        />
        <div className="add-stop-dialog-actions">
          <button type="button" className="add-stop-dialog-btn cancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="add-stop-dialog-btn save">
            Save stop
          </button>
        </div>
      </form>
    </div>
  );
}
