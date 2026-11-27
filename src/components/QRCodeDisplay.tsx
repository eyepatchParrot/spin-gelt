import React, { useEffect, useRef, useState } from 'react';
import QRCode, { QRCodeSegment } from 'qrcode';
import { Check, Copy } from 'lucide-react';

interface QRCodeDisplayProps {
  value: string;
  label?: string;
  primaryAction?: React.ReactNode;
}

const ALPHANUMERIC_RE = /^[0-9A-Z $%*+\-./:]+$/;

export const QRCodeDisplay: React.FC<QRCodeDisplayProps> = ({ value, label, primaryAction }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !value) return;
    let cancelled = false;
    setRenderError(null);

    const payload: string | QRCodeSegment[] = ALPHANUMERIC_RE.test(value)
      ? [{ data: value, mode: 'alphanumeric' }]
      : value;

    const applyFitStyles = () => {
      // qrcode.toCanvas sets inline style.width/height to pixel dimensions; override so CSS box rules
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.imageRendering = 'pixelated';
    };

    const draw = async () => {
      try {
        await QRCode.toCanvas(canvas, payload, {
          scale: 16,
          margin: 2,
          errorCorrectionLevel: 'L',
          color: {
            dark: '#000000',
            light: '#FFFFFF',
          },
        });
        if (!cancelled) applyFitStyles();
      } catch {
        try {
          await QRCode.toCanvas(canvas, value, {
            scale: 16,
            margin: 2,
            errorCorrectionLevel: 'L',
            color: {
              dark: '#000000',
              light: '#FFFFFF',
            },
          });
          if (!cancelled) applyFitStyles();
        } catch (err) {
          if (!cancelled) {
            setRenderError(
              err instanceof Error ? err.message : 'Unable to render QR image. Copy the pairing code below.'
            );
          }
        }
      }
    };

    void draw();
    return () => {
      cancelled = true;
    };
  }, [value]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored
    }
  };

  return (
    <div className="flex w-full flex-col items-center gap-2.5">
      {renderError ? (
        <div className="flex aspect-square w-[min(90vw,calc(100dvh-190px))] max-w-full items-center justify-center rounded-2xl bg-[#3B1E18] p-4 text-center text-xs text-[#FFD6CE]">
          {renderError}
        </div>
      ) : (
        <div className="aspect-square w-[min(90vw,calc(100dvh-190px))] max-w-full overflow-hidden rounded-2xl bg-white p-2 shadow-inner">
          <canvas
            ref={canvasRef}
            className="block h-full w-full"
            style={{ width: '100%', height: '100%', imageRendering: 'pixelated' }}
          />
        </div>
      )}
      {label && <p className="text-center text-xs text-[#D6C9B4]">{label}</p>}
      <div className="flex w-full max-w-[min(90vw,calc(100dvh-190px))] items-center gap-2">
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-xl border border-[#F4E8D3]/15 bg-[#2C211A] px-4 text-xs font-medium text-[#F7F1E5] transition hover:border-[#D99B26]/40"
        >
          {copied ? <Check className="h-4 w-4 text-[#8BD17C]" /> : <Copy className="h-4 w-4 text-[#D99B26]" />}
          <span>{copied ? 'Copied' : 'Copy Code'}</span>
        </button>
        {primaryAction && <div className="min-w-0 flex-1">{primaryAction}</div>}
      </div>
    </div>
  );
};
