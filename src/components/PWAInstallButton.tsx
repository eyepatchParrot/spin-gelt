import React, { useEffect, useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#D99B26]/50 bg-[#D99B26]/15 px-3.5 py-2 text-xs font-semibold text-[#F6CE6E] transition hover:bg-[#D99B26]/25 active:scale-[0.98] whitespace-nowrap shrink-0"
      >
        <Download className="h-4 w-4" />
        <span>Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#F4E8D3]/15 bg-[#2A1E17] px-3.5 py-2 text-xs font-semibold text-[#F7F1E5] transition hover:border-[#D99B26]/40 active:scale-[0.98] whitespace-nowrap shrink-0"
        >
          <Download className="h-4 w-4 text-[#D99B26]" />
          <span>Install</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-4">
            <div className="w-full max-w-sm rounded-3xl border border-[#F4E8D3]/15 bg-[#241B15] p-6 shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-semibold text-[#F7F1E5]">
                  Add to iPhone Home Screen
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="flex h-10 w-10 items-center justify-center rounded-full text-[#D6C9B4] hover:bg-[#F4E8D3]/10"
                  aria-label="Close install instructions"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <ol className="mt-4 space-y-3 text-sm text-[#D6C9B4]">
                <li className="flex items-start gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#D99B26]/20 text-xs font-bold text-[#F6CE6E]">
                    1
                  </span>
                  <span>
                    Tap the <strong className="inline-flex items-center gap-1 text-[#F7F1E5]">Share <Share className="h-3.5 w-3.5 text-[#D99B26]" /></strong> button in Safari&apos;s toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#D99B26]/20 text-xs font-bold text-[#F6CE6E]">
                    2
                  </span>
                  <span>
                    Scroll down and tap <strong className="text-[#F7F1E5]">Add to Home Screen</strong>.
                  </span>
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-6 h-11 w-full rounded-xl bg-[#D99B26] text-sm font-semibold text-[#1A1410] transition hover:bg-[#E8AC38]"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div className="pointer-events-none fixed top-14 left-1/2 z-40 -translate-x-1/2 rounded-lg border border-[#D99B26]/35 bg-[#2A1E17] px-3 py-1.5 text-xs font-medium text-[#F6CE6E] shadow-lg whitespace-nowrap">
      Offline Mode · Local Wi-Fi QR pairing still works
    </div>
  );
};
