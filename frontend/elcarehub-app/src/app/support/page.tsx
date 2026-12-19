/**
 * app/support/page.tsx
 *
 * Work item B — Support center landing page.
 * Displays the report form with category guidance, SLA expectations,
 * and clear documentation of what the platform can and cannot resolve.
 */

"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { LifeBuoy, Info, ExternalLink } from "lucide-react";
import { SupportForm } from "@/components/SupportForm";
import type { SupportFormContext } from "@/components/SupportForm";
import { useTranslation } from "@/lib/i18n";

function SupportPageContent() {
  const params = useSearchParams();
  const { t } = useTranslation();

  const context: SupportFormContext = {
    listingId:         params.get("listing_id")          ?? undefined,
    auctionId:         params.get("auction_id")          ?? undefined,
    txHash:            params.get("tx")                  ?? undefined,
    ipfsCid:           params.get("cid")                 ?? undefined,
    collectionAddress: params.get("collection")          ?? undefined,
  };

  return (
    <div className="min-h-screen bg-midnight-950 pt-24 pb-16">
      <div className="mx-auto max-w-2xl px-4 sm:px-6">

        {/* Header */}
        <div className="mb-8 space-y-2">
          <div className="flex items-center gap-3">
            <LifeBuoy className="h-6 w-6 text-brand-400" aria-hidden="true" />
            <h1 className="text-3xl font-bold text-white">{t("support.title")}</h1>
          </div>
          <p className="text-gray-400">
            {t("support.subtitle")}
          </p>
        </div>

        {/* Route reference for contributors */}
        <div className="mb-8 rounded-2xl border border-white/5 bg-white/5 p-5">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-400">
            {t("support.routeReference.title")}
          </h2>
          <p className="mb-3 text-sm text-gray-300">
            {t("support.routeReference.intro")}
          </p>
          <div className="space-y-3">
            <div className="flex items-start gap-3 rounded-xl bg-midnight-950/50 p-3">
              <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500/20 text-xs font-bold text-brand-400">
                L
              </span>
              <div className="space-y-1">
                <p className="text-sm font-medium text-white">{t("support.routeReference.fixedPrice")}</p>
                <p className="font-mono text-xs text-gray-400">/listings/[id]</p>
                <p className="text-xs text-gray-500">
                  {t("support.routeReference.example")}: <span className="text-gray-400">/listings/123</span>
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3 rounded-xl bg-midnight-950/50 p-3">
              <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-xs font-bold text-amber-400">
                A
              </span>
              <div className="space-y-1">
                <p className="text-sm font-medium text-white">{t("support.routeReference.auction")}</p>
                <p className="font-mono text-xs text-gray-400">/auctions/[id]</p>
                <p className="text-xs text-gray-500">
                  {t("support.routeReference.example")}: <span className="text-gray-400">/auctions/456</span>
                </p>
              </div>
            </div>
          </div>
          <p className="mt-3 text-xs text-gray-500">
            {t("support.routeReference.note")}
          </p>
        </div>

        {/* Platform limits info box */}
        <div className="mb-8 rounded-2xl border border-brand-500/20 bg-brand-500/5 p-5 space-y-3">
          <div className="flex items-start gap-3">
            <Info className="h-5 w-5 text-brand-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-2 text-sm text-gray-300">
              <p className="font-semibold text-white">{t("support.limits.title")}</p>
              <ul className="space-y-1 list-disc list-inside text-gray-400">
                <li>{t("support.limits.canHide")}</li>
                <li>{t("support.limits.cannotReverse")}</li>
                <li>{t("support.limits.cannotDeleteIpfs")}</li>
                <li>{t("support.limits.cannotAccessWallet")}</li>
              </ul>
              <a
                href="/help"
                className="inline-flex items-center gap-1 text-brand-400 underline hover:text-brand-300 text-xs"
              >
                {t("support.limits.helpLink")} <ExternalLink size={11} aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>

        {/* Context banner (when linked from a resource page) */}
        {(context.listingId || context.auctionId || context.txHash || context.collectionAddress) && (
          <div className="mb-6 rounded-xl border border-white/10 bg-white/5 p-4 text-sm text-gray-300">
            <span className="font-semibold text-white">{t("support.context.prefilled")} </span>
            {context.listingId    && <span>{t("support.context.listing")} #{context.listingId} </span>}
            {context.auctionId    && <span>{t("support.context.auction")} #{context.auctionId} </span>}
            {context.txHash       && <span className="font-mono">{t("support.context.tx")} {context.txHash.slice(0, 12)}… </span>}
            {context.collectionAddress && <span className="font-mono">{context.collectionAddress.slice(0, 10)}… </span>}
          </div>
        )}

        {/* Form */}
        <div className="bg-midnight-900 border border-white/5 rounded-2xl p-6">
          <SupportForm context={context} />
        </div>

        {/* Response policy summary */}
        <div className="mt-8 space-y-3">
          <h2 className="text-lg font-semibold text-white">{t("support.responsePolicy.title")}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            {[
              { key: 'spam',          sla: '4 h',   color: 'text-red-400' },
              { key: 'displayBug',    sla: '8 h',   color: 'text-orange-400' },
              { key: 'unauthorized',  sla: '24 h',  color: 'text-yellow-400' },
              { key: 'txConfusion',   sla: '24 h',  color: 'text-yellow-400' },
              { key: 'metadata',      sla: '48 h',  color: 'text-blue-400' },
              { key: 'ipfs',          sla: '48 h',  color: 'text-blue-400' },
              { key: 'other',         sla: '72 h',  color: 'text-gray-400' },
            ].map(({ key, sla, color }) => (
              <div key={key} className="flex justify-between items-center rounded-lg bg-white/5 px-4 py-2">
                <span className="text-gray-300">{t(`support.responsePolicy.categories.${key}`)}</span>
                <span className={`font-semibold ${color}`}>{sla}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-500">
            {t("support.responsePolicy.note")}
          </p>
        </div>

      </div>
    </div>
  );
}

export default function SupportPage() {
  const { t } = useTranslation();

  return (
    <Suspense fallback={
      <div className="min-h-screen bg-midnight-950 pt-24 flex items-center justify-center">
        <p className="text-gray-400">{t("support.loading")}</p>
      </div>
    }>
      <SupportPageContent />
    </Suspense>
  );
}
