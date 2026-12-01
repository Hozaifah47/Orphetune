export type RoutableContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };
type DevicePicker = MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> };

const preference = "orphetune.audio-output";

export function supportsAudioOutput() {
  return typeof (window.AudioContext?.prototype as RoutableContext | undefined)?.setSinkId === "function"
    && Boolean(navigator.mediaDevices?.enumerateDevices);
}

export function outputPicker() {
  const devices = navigator.mediaDevices as DevicePicker | undefined;
  return devices?.selectAudioOutput?.bind(devices);
}

export function savedAudioOutput() {
  return localStorage.getItem(preference) ?? "";
}

const changes = new EventTarget();

export function subscribeAudioOutput(listener: () => void) {
  changes.addEventListener("change", listener);
  return () => changes.removeEventListener("change", listener);
}

export async function changeAudioOutput(context: RoutableContext, id: string) {
  if (!context.setSinkId) throw new Error("Choose an output in your system sound settings.");
  await context.setSinkId(id);
  if (id) localStorage.setItem(preference, id);
  else localStorage.removeItem(preference);
  changes.dispatchEvent(new Event("change"));
}

export async function restoreAudioOutput(context: RoutableContext) {
  const id = savedAudioOutput();
  if (!id || !context.setSinkId) return;
  try {
    await context.setSinkId(id);
  } catch {
    localStorage.removeItem(preference);
    changes.dispatchEvent(new Event("change"));
  }
}
