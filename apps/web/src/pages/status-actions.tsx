import { Alert, Button, Dialog, errorMessage, Field, Input, useApi } from '@hms/ui';
import { useState } from 'react';

/** Activate/deactivate with a mandatory reason for deactivation (records are never deleted). */
export function ActiveToggle({
  path,
  active,
  version,
  noun,
  onDone,
}: {
  path: string;
  active: boolean;
  version: number;
  noun: string;
  onDone: () => void;
}) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await api.post(`${path}/${active ? 'deactivate' : 'activate'}`, active ? { reason } : {}, { version });
      setOpen(false);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        variant={active ? 'secondary' : 'primary'}
        onClick={() => (active ? setOpen(true) : void submit())}
        busy={busy && !open}
      >
        {active ? `Deactivate ${noun}` : `Activate ${noun}`}
      </Button>
      {!open && error && <Alert>{error}</Alert>}
      <Dialog open={open} title={`Deactivate ${noun}`} onClose={() => setOpen(false)}>
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            The {noun} and its history are kept. You can reactivate it later.
          </p>
          {error && <Alert>{error}</Alert>}
          <Field label="Reason">
            {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              busy={busy}
              disabled={reason.trim().length < 3}
              onClick={() => void submit()}
            >
              Deactivate
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
