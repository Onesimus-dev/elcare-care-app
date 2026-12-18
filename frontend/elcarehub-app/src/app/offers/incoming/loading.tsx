import { PageLoadingShell } from "@/components/shared/PageLoadingShell";

export default function IncomingOffersLoading() {
  return (
    <PageLoadingShell
      title="Incoming offers"
      description="Loading offers sent to you."
      statusLabel="Loading incoming offers"
      rows={5}
    />
  );
}