import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, Keyboard, X } from 'lucide-react';

interface QRScannerModalProps {
  title: string;
  subtitle: string;
  onScan: (rawText: string) => void;
  onClose: () => void;
}

export const QRScannerModal: React.FC<QRScannerModalProps> = ({
  title,
  subtitle,
  onScan,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const [mode, setMode] = useState<'camera' | 'paste'>('camera');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');

  useEffect(() => {
    if (mode !== 'camera') return;

    let stopped = false;
    let stream: MediaStream | null = null;
    let timerId = 0;

    const startCamera = async () => {
      try {
        setCameraError(null);
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 1280 },
          },
          audio: false,
        });

        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const scanLoop = () => {
          if (stopped) return;
          const v = videoRef.current;
          const c = canvasRef.current;
          if (v && c && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            const minSide = Math.min(v.videoWidth, v.videoHeight);
            const sx = Math.floor((v.videoWidth - minSide) / 2);
            const sy = Math.floor((v.videoHeight - minSide) / 2);
            const scanSize = 560;
            c.width = scanSize;
            c.height = scanSize;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(v, sx, sy, minSide, minSide, 0, 0, scanSize, scanSize);
              const imgData = ctx.getImageData(0, 0, scanSize, scanSize);
              const code = jsQR(imgData.data, scanSize, scanSize, {
                inversionAttempts: 'dontInvert',
              });
              if (code?.data) {
                stopped = true;
                stream?.getTracks().forEach((t) => t.stop());
                onScanRef.current(code.data);
                return;
              }
            }
          }
          // Throttle to ~10fps to keep camera scanning cool on mobile batteries
          timerId = window.setTimeout(scanLoop, 95);
        };

        timerId = window.setTimeout(scanLoop, 150);
      } catch {
        setCameraError('Camera access was blocked or unavailable. You can paste the pairing code instead.');
      }
    };

    void startCamera();

    return () => {
      stopped = true;
      clearTimeout(timerId);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [mode]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualCode.trim();
    if (cleaned) {
      onScan(cleaned);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-4">
      <div className="w-full max-w-md rounded-3xl border border-[#F4E8D3]/15 bg-[#241B15] p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-display text-lg font-semibold text-[#F7F1E5]">{title}</h3>
            <p className="mt-1 text-xs text-[#D6C9B4]">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#D6C9B4] hover:bg-[#F4E8D3]/10"
            aria-label="Close scanner"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Mode Toggle */}
        <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl bg-[#18120E] p-1">
          <button
            type="button"
            onClick={() => setMode('camera')}
            className={`flex min-h-[44px] items-center justify-center gap-2 rounded-lg text-xs font-semibold transition ${
              mode === 'camera'
                ? 'bg-[#D99B26] text-[#1A1410]'
                : 'text-[#D6C9B4] hover:text-[#F7F1E5]'
            }`}
          >
            <Camera className="h-4 w-4" />
            <span>Scan Camera</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('paste')}
            className={`flex min-h-[44px] items-center justify-center gap-2 rounded-lg text-xs font-semibold transition ${
              mode === 'paste'
                ? 'bg-[#D99B26] text-[#1A1410]'
                : 'text-[#D6C9B4] hover:text-[#F7F1E5]'
            }`}
          >
            <Keyboard className="h-4 w-4" />
            <span>Paste Code</span>
          </button>
        </div>

        {mode === 'camera' ? (
          <div className="mt-4">
            {cameraError ? (
              <div className="rounded-2xl border border-[#D99B26]/30 bg-[#1A1410] p-5 text-center">
                <p className="text-sm text-[#D6C9B4]">{cameraError}</p>
                <button
                  type="button"
                  onClick={() => setMode('paste')}
                  className="mt-4 h-11 rounded-xl bg-[#D99B26] px-5 text-xs font-semibold text-[#1A1410]"
                >
                  Switch to Paste Code
                </button>
              </div>
            ) : (
              <div className="relative aspect-square w-full overflow-hidden rounded-2xl border border-[#F4E8D3]/15 bg-black">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className="h-full w-full object-cover"
                />
                <canvas ref={canvasRef} className="hidden" />
                {/* Framing Reticle */}
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="h-52 w-52 rounded-2xl border-2 border-[#F6CE6E]/80 shadow-[0_0_0_9999px_rgba(16,12,9,0.45)]" />
                </div>
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={handleManualSubmit} className="mt-4 space-y-3">
            <textarea
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              placeholder="Paste the Z:... pairing code here"
              rows={4}
              className="w-full rounded-2xl border border-[#F4E8D3]/15 bg-[#18120E] p-3 text-xs text-[#F7F1E5] placeholder:text-[#8E7F6B] focus:border-[#D99B26] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!manualCode.trim()}
              className="h-12 w-full rounded-xl bg-[#D99B26] text-sm font-semibold text-[#1A1410] transition hover:bg-[#E8AC38] disabled:opacity-40"
            >
              Connect with Code
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
