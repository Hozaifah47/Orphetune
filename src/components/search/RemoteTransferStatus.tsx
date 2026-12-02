import { useState } from "react";
import { cancelDownload } from "@/services/tauriCommands";
import { useRemoteTransfer } from "@/stores/remoteTransfer";

export function RemoteTransferStatus() {
  const { message, cancelId } = useRemoteTransfer();
  const [error, setError] = useState("");
  if (!message) return null;
  return <div className="flex flex-wrap items-baseline gap-3 py-2 text-xs">
    <span role="status" className="text-muted">{message}</span>
    {cancelId && <button type="button" className="text-bright-red" onClick={() => {
      setError("");
      void cancelDownload(cancelId).catch(reason => setError(String(reason)));
    }}>Cancel server download</button>}
    {error && <span role="alert">{error}</span>}
  </div>;
}
