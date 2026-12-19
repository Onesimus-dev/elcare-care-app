import { PageLoadingShell } from "@/components/ui/PageLoadingShell";

export default function OffersLoading() {
  return (
    <PageLoadingShell
      title="Loading offers"
      description="Fetching the latest offers for you."
      regions={["header", "list"]}
    />
  );
}