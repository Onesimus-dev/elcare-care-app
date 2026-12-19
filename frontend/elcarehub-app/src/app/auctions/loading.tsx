import StableLoadingShell from "@/components/loading/StableLoadingShell";

export default function AuctionsLoading() {
  return (
    <StableLoadingShell
      title="Auctions"
      description="Loading auctions"
      variant="grid"
      gridClassName="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6"
      itemCount={6}
      itemClassName="h-72 rounded-2xl"
    />
  );
}