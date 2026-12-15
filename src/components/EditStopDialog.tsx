import type { FormEvent } from 'react';
import type { RouteStop } from '../types';

interface EditStopDialogProps {
  stop: RouteStop | null;
  onCancel: () => void;
  onSave: (name: string) => void;
  onDelete: () => void;
}

export function EditStopDialog({
  stop,
  onCancel,
  onSave,
  onDelete,
}: EditStopDialogProps) {
  if (!stop) return null;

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
        aria-labelledby="edit-stop-title"
        onSubmit={handleSubmit}
      >
        <h2 id="edit-stop-title" className="add-stop-dialog-title">
          Edit stop
        </h2>
        <input
          className="add-stop-dialog-input"
          type="text"
          name="stopName"
          defaultValue={stop.name}
          placeholder="Stop name"
          maxLength={80}
          autoFocus
          required
        />
        <div className="add-stop-dialog-actions">
          <button
            type="button"
            className="add-stop-dialog-btn delete"
            onClick={onDelete}
          >
            Delete
          </button>
          <button type="button" className="add-stop-dialog-btn cancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="add-stop-dialog-btn save">
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
