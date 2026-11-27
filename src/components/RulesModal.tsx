import React from 'react';
import { X } from 'lucide-react';
import { DREIDEL_LETTERS, DreidelLetter } from '../types/game';

interface RulesModalProps {
  onClose: () => void;
}

const ORDER: DreidelLetter[] = ['N', 'G', 'H', 'S'];

export const RulesModal: React.FC<RulesModalProps> = ({ onClose }) => {
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-md rounded-3xl border border-[#F4E8D3]/15 bg-[#241B15] p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-xl font-semibold text-[#F7F1E5]">
            Classic Diaspora Rules
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 w-11 items-center justify-center rounded-full text-[#D6C9B4] hover:bg-[#F4E8D3]/10"
            aria-label="Close rules"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="mt-2 text-xs leading-relaxed text-[#D6C9B4]">
          Everyone antes 1 gelt whenever the center pot is empty. Swipe horizontally on your turn to spin. Last player holding gelt wins.
        </p>

        <div className="mt-4 divide-y divide-[#F4E8D3]/10">
          {ORDER.map((key) => {
            const item = DREIDEL_LETTERS[key];
            return (
              <div key={key} className="flex items-center gap-4 py-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-[#D99B26]/35 bg-[#1A1410] font-display text-2xl font-bold text-[#F6CE6E]">
                  {item.hebrew}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2 text-sm font-semibold text-[#F7F1E5]">
                    <span>{item.name}</span>
                    <span className="text-xs font-medium text-[#D99B26]">· {item.actionLabel}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-[#D6C9B4]">{item.ruleSummary}</p>
                </div>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="mt-5 h-11 w-full rounded-xl bg-[#D99B26] text-sm font-semibold text-[#1A1410] transition hover:bg-[#E8AC38]"
        >
          Back to Table
        </button>
      </div>
    </div>
  );
};
