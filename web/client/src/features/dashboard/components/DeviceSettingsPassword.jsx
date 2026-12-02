import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';

export default function DeviceSettingsPassword({ onConfirm, onClose }) {
  const dialog = useRef(null);
  const input = useRef(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
    input.current.focus();
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError('');
    try {
      await onConfirm(password);
    } catch (failure) {
      setError(failure.message);
      input.current.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog id="device-settings-password" ref={dialog} aria-labelledby="device-settings-password-title"
      onClose={onClose} onCancel={(event) => { if (busy) event.preventDefault(); }}
      className="fixed inset-0 m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-md overflow-y-auto rounded-xl border border-border bg-card p-0 text-card-foreground shadow-2xl backdrop:bg-black/55">
      <form onSubmit={submit} className="grid gap-4 p-4 sm:p-5">
        <h2 id="device-settings-password-title" className="text-lg font-semibold">Mật khẩu quản trị thiết bị</h2>
        <label className="grid gap-1.5 text-sm font-medium">
          Mật khẩu
          <Input ref={input} name="password" type="password" autoComplete="current-password" required
            className="min-h-11" value={password} readOnly={busy}
            aria-invalid={Boolean(error)} aria-describedby={error ? 'device-settings-password-error' : undefined}
            onChange={(event) => { setPassword(event.target.value); setError(''); }} />
        </label>
        {error && <p id="device-settings-password-error" className="text-sm text-danger" role="alert">{error}</p>}
        <p className="text-sm text-muted-foreground">Trình duyệt này sẽ ghi nhớ mật khẩu sau khi xác thực.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" className="min-h-11" disabled={busy}
            onClick={() => dialog.current.close()}>Hủy</Button>
          <Button type="submit" className="min-h-11" disabled={!password || busy} aria-busy={busy}>
            {busy ? 'Đang xác thực…' : 'Tiếp tục'}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
