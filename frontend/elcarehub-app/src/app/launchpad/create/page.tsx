"use client";

import { useEffect, useState } from "react";
import { Navbar } from "@/components/Navbar";
import { Breadcrumb } from "@/components/Breadcrumb";
import { CollectionForm } from "@/components/CollectionForm";
import {
  clearListingWizardDraft,
  loadListingWizardDraft,
  type ListingWizardDraft,
} from "@/lib/listingWizardDraft";

type DraftStatus =
  | { kind: "none" }
  | { kind: "available"; draft: ListingWizardDraft }
  | { kind: "expired" }
  | { kind: "invalid" };

export default function CreateCollectionPage() {
  const [draftStatus, setDraftStatus] = useState<DraftStatus>({ kind: "none" });
  const [restoredDraft, setRestoredDraft] = useState<ListingWizardDraft | null>(null);

  useEffect(() => {
    const result = loadListingWizardDraft();

    if (!result) {
      setDraftStatus({ kind: "none" });
      return;
    }

    if (result.status === "expired") {
      setDraftStatus({ kind: "expired" });
      return;
    }

    if (result.status === "invalid") {
      setDraftStatus({ kind: "invalid" });
      return;
    }

    setDraftStatus({ kind: "available", draft: result.draft });
  }, []);

  const handleRestoreDraft = () => {
    if (draftStatus.kind !== "available") return;
    setRestoredDraft(draftStatus.draft);
    setDraftStatus({ kind: "none" });
  };

  const handleDiscardDraft = () => {
    clearListingWizardDraft();
    setRestoredDraft(null);
    setDraftStatus({ kind: "none" });
  };

  return (
    <div className="min-h-screen bg-brand-50/20">
      <Navbar />

      <div className="pt-24 pb-12">
        <div className="max-w-7xl mx-auto px-4">
          <Breadcrumb
            items={[
              { label: "Launchpad", href: "/launchpad" },
              { label: "New Collection" },
            ]}
            className="mb-6"
          />
          <div className="flex flex-col items-center mb-8">
            <span className="inline-block px-4 py-1.5 rounded-full bg-brand-100 text-brand-600 text-sm font-bold uppercase tracking-widest mb-4">
              Creator Studio
            </span>
            <h1 className="text-5xl font-display font-black text-gray-900 text-center">
              New Collection
            </h1>
          </div>

          {draftStatus.kind === "available" && (
            <div
              role="status"
              aria-live="polite"
              className="mb-6 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
            >
              <h2 className="text-lg font-bold text-gray-900">
                Saved draft found
              </h2>
              <p className="mt-1 text-sm text-gray-600">
                We found a saved draft from a previous session. Restore it to
                continue where you left off, or discard it to start fresh. Only
                non-sensitive listing details are stored locally; wallet
                signatures and private keys are never saved.
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={handleRestoreDraft}
                  className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
                >
                  Restore draft
                </button>
                <button
                  type="button"
                  onClick={handleDiscardDraft}
                  className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
                >
                  Discard draft
                </button>
              </div>
            </div>
          )}

          {draftStatus.kind === "expired" && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-5"
            >
              <h2 className="text-lg font-bold text-amber-900">
                Your saved draft has expired
              </h2>
              <p className="mt-1 text-sm text-amber-800">
                Drafts are kept for a limited time to protect your data. This
                draft is no longer available, so please re-enter your listing
                details. No private or signing data was ever stored.
              </p>
              <div className="mt-4">
                <button
                  type="button"
                  onClick={handleDiscardDraft}
                  className="rounded-lg border border-amber-300 bg-white px-4 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Clear expired draft
                </button>
              </div>
            </div>
          )}

          {draftStatus.kind === "invalid" && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-red-200 bg-red-50 p-5"
            >
              <h2 className="text-lg font-bold text-red-900">
                Saved draft could not be read
              </h2>
              <p className="mt-1 text-sm text-red-800">
                The saved draft appears to be corrupted or from an incompatible
                version. You can clear it and start a new listing. Sensitive
                data such as private keys or wallet signatures is never stored.
              </p>
              <div className="mt-4">
                <button
                  type="button"
                  onClick={handleDiscardDraft}
                  className="rounded-lg border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-900 hover:bg-red-100"
                >
                  Clear invalid draft
                </button>
              </div>
            </div>
          )}

          <CollectionForm initialDraft={restoredDraft} />
        </div>
      </div>
    </div>
  );
}