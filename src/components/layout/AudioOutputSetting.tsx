import { useEffect, useState, useSyncExternalStore } from "react";
import { audioEngine } from "@/services/audioEngine";
import { outputPicker, savedAudioOutput, subscribeAudioOutput, supportsAudioOutput } from "@/services/audioOutput";

export function AudioOutputSetting() {
  const supported = supportsAudioOutput();
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const selected = useSyncExternalStore(subscribeAudioOutput, savedAudioOutput);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const picker = outputPicker();

  useEffect(() => {
    if (!supported) return;
    const devices = navigator.mediaDevices;
    let revision = 0;
    async function refresh() {
      const current = ++revision;
      try {
        const all = await devices.enumerateDevices();
        if (revision === current) setOutputs(all.filter(d => d.kind === "audiooutput" && d.deviceId && d.deviceId !== "default"));
      } catch {
        if (revision === current) setError("Could not list audio outputs.");
      }
    }
    void refresh();
    devices.addEventListener("devicechange", refresh);
    return () => { revision++; devices.removeEventListener("devicechange", refresh); };
  }, [supported]);

  async function choose(id: string, openPicker = false) {
    setBusy(true);
    setError("");
    try {
      const device = openPicker ? await picker?.() : undefined;
      const next = device?.deviceId ?? id;
      await audioEngine.setOutputDevice(next);
      if (device) setOutputs(old => old.some(d => d.deviceId === next) ? old : [...old, device]);
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === "AbortError"))
        setError("Could not switch audio output. Check the device and its permissions.");
    } finally { setBusy(false); }
  }

  if (!supported) return <p className="mb-3 text-muted">Audio output follows your system sound settings.</p>;
  return <fieldset disabled={busy} className="mb-3">
    <legend className="mb-1 text-muted">Audio output</legend>
    <select aria-label="Audio output" className="max-w-full border border-crimson bg-bg-light px-2 py-1 text-white"
      value={selected} onChange={event => void choose(event.target.value)}>
      <option value="">System default</option>
      {selected && !outputs.some(d => d.deviceId === selected) && <option value={selected}>Saved output</option>}
      {outputs.map((device, i) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Output ${i + 1}`}</option>)}
    </select>
    {picker && <button type="button" className="ml-3 text-bright-red" onClick={() => void choose("", true)}>Choose another device</button>}
    {error && <p role="alert" className="text-bright-red">{error}</p>}
  </fieldset>;
}
