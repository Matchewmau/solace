import { Dialog, DialogActions } from "./Dialog";
import { Button } from "./ui";

/**
 * Destructive-action confirmation built on the shared Dialog.
 * The confirm button is disabled while the caller reports a pending request;
 * a failed request surfaces as an alert line without closing the dialog.
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Delete",
  pending,
  error,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  pending: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onClose={onCancel} title={title}>
      <p className="text-base text-ink/80">{message}</p>
      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-box bg-danger-tint px-3 py-2 text-sm text-danger"
        >
          {error}
        </p>
      ) : null}
      <DialogActions>
        <Button onClick={onCancel}>Cancel</Button>
        <Button
          variant="danger"
          disabled={pending}
          loading={pending}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
