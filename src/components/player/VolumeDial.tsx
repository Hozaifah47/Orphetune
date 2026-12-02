import ouroboros from "../../../src-tauri/icons/128x128.png";
import { useCallback, useRef, useState } from "react";
import { usePlayerStore } from "@/stores/playerStore";

export function VolumeDial() {
  const volume = usePlayerStore((s) => s.volume);
  const setVolume = usePlayerStore((s) => s.setVolume);

  const dialRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const previousAngle = useRef<number | null>(null);

  const calculateVolumeFromEvent = useCallback((e: PointerEvent) => {
    const rect = dialRef.current?.getBoundingClientRect();
    if (!rect) return;
    const dx = e.clientX - rect.left - rect.width / 2;
    const dy = e.clientY - rect.top - rect.height / 2;
    if (Math.hypot(dx, dy) < 5) return;

    const angle = Math.atan2(dx, -dy) * 180 / Math.PI;
    const previous = previousAngle.current;
    // Unwrap the angle at the bottom seam so a drag stays at its endpoint.
    const continuous = previous === null ? angle : angle + 360 * Math.round((previous - angle) / 360);
    previousAngle.current = continuous;
    setVolume(Math.max(0, Math.min(1, (continuous + 135) / 270)));
  }, [setVolume]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    previousAngle.current = null;
    setIsDragging(true);
    calculateVolumeFromEvent(e.nativeEvent);
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    setVolume(Math.max(0, Math.min(1, volume + delta)));
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    let delta = 0;
    switch (e.key) {
      case "ArrowUp":
      case "ArrowRight":
        delta = 0.05;
        break;
      case "ArrowDown":
      case "ArrowLeft":
        delta = -0.05;
        break;
      case "PageUp":
        delta = 0.1;
        break;
      case "PageDown":
        delta = -0.1;
        break;
      case "Home":
        setVolume(0);
        e.preventDefault();
        return;
      case "End":
        setVolume(1);
        e.preventDefault();
        return;
      default:
        return;
    }
    e.preventDefault();
    setVolume(Math.max(0, Math.min(1, volume + delta)));
  };

  const volPercent = Math.round(volume * 100);

  return (
    <div className="flex items-center gap-2">
      <div
        ref={dialRef}
        role="slider"
        tabIndex={0}
        aria-label="Volume"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={volPercent}
        aria-valuetext={`${volPercent}%`}
        onPointerDown={handlePointerDown}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) calculateVolumeFromEvent(e.nativeEvent);
        }}
        onLostPointerCapture={() => setIsDragging(false)}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        className={`relative flex h-12 w-12 touch-none shrink-0 cursor-pointer select-none items-center justify-center transition-fast focus-visible:outline-2 focus-visible:outline-bright-red ${
          isDragging ? "text-white" : "text-muted hover:text-white"
        }`}
        title={`Volume: ${volPercent}%`}
      >
        <img src={ouroboros} alt="" draggable={false} className="pointer-events-none absolute h-10 w-10" />
        <svg viewBox="0 0 48 48" className="relative h-full w-full" aria-hidden="true">
          <path d="M9.15 38.85 A21 21 0 1 1 38.85 38.85" fill="none" stroke="#704343" strokeWidth="2" />
          <path d="M9.15 38.85 A21 21 0 1 1 38.85 38.85" fill="none" stroke="#FF3333"
            strokeWidth="2" pathLength="100" strokeDasharray={`${volPercent} 100`} />
          <g transform={`rotate(${volume * 270 - 135} 24 24)`}>
            <path d="M24 1v5" stroke="currentColor" strokeWidth="2.5" />
          </g>
        </svg>
      </div>

      <span className="w-8 font-mono text-[11px] text-muted text-right">
        {volPercent}%
      </span>
    </div>
  );
}
