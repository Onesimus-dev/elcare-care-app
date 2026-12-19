import React from "react";
import { AlertTriangle, ShieldAlert, X, Loader2 } from "lucide-react";
import { useModalA11y } from "@/hooks/useModalA11y";
import { StatusAnnouncer } from "@/components/a11y/StatusAnnouncer";

interface AdminConfirmationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  actionDescription: string;
  /** Explicit identifier of the listing, offer, auction, artist, or contract affected. */
  affectedResource?: string;
  consequences: string[];
  isProcessing?: boolean;
  confirmText?: string;
  /** Explicit cancel button wording (e.g. "Keep Listing", "Keep Offer"). Default: "Cancel" */
  cancelText?: string;
  confirmVariant?: "danger" | "warning" | "info";
  /** Backwards-compatible alias for `confirmVariant`. */
  variant?: "danger" | "warning" | "info";
  /** Explicit text severity label so warnings never rely on icon or color alone. */
  severityLabel?: string;
  /** Non-blocking inline notice shown when wallet signing is cancelled or returns without receipt. */
  walletStatusNote?: string | null;
}

const DEFAULT_SEVERITY_LABELS: Record<"danger" | "warning" | "info", string> = {
  danger: "Irreversible on-chain action",
  warning: "High-impact on-chain action",
  info: "On-chain confirmation required",
};

export function AdminConfirmationModal({
  isOpen,
  onClose,
  onConfirm,
  title,
  actionDescription,
  affectedResource,
  consequences,
  isProcessing = false,
  confirmText = "Confirm Action",
  cancelText = "Cancel",
  confirmVariant,
  variant,
  severityLabel,
  walletStatusNote,
}: AdminConfirmationModalProps) {
  const resolvedVariant = confirmVariant ?? variant ?? "danger";
  const resolvedSeverityLabel =
    severityLabel ?? DEFAULT_SEVERITY_LABELS[resolvedVariant];
  const { dialogRef, titleId, descriptionId } = useModalA11y(isOpen, () => {
    if (!isProcessing) onClose();
  });

  if (!isOpen) return null;

  const statusMessage = isProcessing
    ? `${confirmText.replace(/\.\.\.$/, "")} awaiting wallet signature and Stellar ledger confirmation. Nothing is finalized on-chain until a receipt is returned.`
    : walletStatusNote ?? "";

  const variantClasses = {
    danger: "bg-red-600 hover:bg-red-700 focus:ring-red-500 shadow-red-200",
    warning: "bg-orange-500 hover:bg-orange-600 focus:ring-orange-400 shadow-orange-200",
    info: "bg-brand-500 hover:bg-brand-600 focus:ring-brand-400 shadow-brand-200",
  };

  const iconClasses = {
    danger: "text-red-600 bg-red-50",
    warning: "text-orange-600 bg-orange-50",
    info: "text-brand-600 bg-brand-50",
  };

  const badgeClasses = {
    danger: "bg-red-50 text-red-700 border-red-200",
    warning: "bg-orange-50 text-orange-700 border-orange-200",
    info: "bg-brand-50 text-brand-700 border-brand-200",
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-midnight-950/40 backdrop-blur-sm animate-in fade-in duration-200">
      <div
        className="absolute inset-0"
        aria-hidden="true"
        onClick={() => {
          if (!isProcessing) onClose();
        }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        data-testid="admin-confirmation-modal"
        className="relative w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl animate-in zoom-in-95 duration-200 outline-none"
      >
        <StatusAnnouncer message={statusMessage} />

        {/* Header */}
        <div className="flex items-start justify-between border-b border-gray-100 p-6">
          <div className="flex items-start gap-3">
            <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${iconClasses[resolvedVariant]}`} aria-hidden="true">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <div>
              <span
                data-testid="confirmation-severity-label"
                className={`mb-1.5 inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${badgeClasses[resolvedVariant]}`}
              >
                {resolvedSeverityLabel}
              </span>
              <h3 id={titleId} className="font-display text-xl font-bold text-midnight-950">{title}</h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cancel and close dialog"
            className="-m-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:pointer-events-none disabled:opacity-40"
            disabled={isProcessing}
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6">
          <div id={descriptionId} className="mb-5 rounded-2xl bg-gray-50 p-4 text-sm text-gray-600 border border-gray-100 space-y-2">
            <div>
              <p className="font-medium text-midnight-900 mb-1">Action: {title}</p>
              <p className="leading-relaxed">{actionDescription}</p>
            </div>
            {affectedResource && (
              <div className="pt-2 border-t border-gray-200/70" data-testid="confirmation-affected-resource">
                <p className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                  Affected Resource
                </p>
                <p className="mt-0.5 font-mono text-xs text-midnight-900 break-all">
                  {affectedResource}
                </p>
              </div>
            )}
          </div>

          <div className="mb-6">
            <p className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-gray-500">
              <AlertTriangle className="h-3.5 w-3.5 text-orange-500" aria-hidden="true" />
              Consequences
            </p>
            <ul className="space-y-2">
              {consequences.map((c, i) => (
                <li key={i} className="flex items-start gap-2.5 text-sm text-gray-600">
                  <div className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-gray-300" aria-hidden="true" />
                  {c}
                </li>
              ))}
            </ul>
          </div>

          {walletStatusNote && (
            <div
              role="status"
              data-testid="confirmation-wallet-note"
              className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900"
            >
              {walletStatusNote}
            </div>
          )}

          <div className="flex flex-col gap-3">
            <button
              type="button"
              onClick={onConfirm}
              disabled={isProcessing}
              aria-busy={isProcessing}
              data-testid="confirmation-confirm-btn"
              className={`flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-sm font-bold text-white shadow-lg transition-all focus:outline-none focus:ring-2 focus:ring-offset-2 active:scale-95 disabled:opacity-50 disabled:active:scale-100 ${variantClasses[resolvedVariant]}`}
            >
              {isProcessing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Processing...
                </>
              ) : (
                confirmText
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={isProcessing}
              data-testid="confirmation-cancel-btn"
              className="w-full rounded-2xl py-3 text-sm font-semibold text-gray-600 transition-colors hover:bg-gray-50 hover:text-gray-800 disabled:pointer-events-none disabled:opacity-40"
            >
              {cancelText}
            </button>
          </div>
        </div>

        {/* Footer Note */}
        <div className="bg-gray-50/70 px-6 py-4 text-center border-t border-gray-100">
          <p className="text-[11px] font-medium text-gray-500 leading-snug">
            Requires wallet signature. Changes take effect on-chain only after Stellar ledger confirmation—closing the wallet prompt leaves this confirmation open without modifying on-chain state.
          </p>
        </div>
      </div>
    </div>
  );
}
