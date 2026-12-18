import PageLoading from "@/components/PageLoading";

export default function ExploreLoading() {
  return (
    <PageLoading
      label="Loading explore"
      variant="grid"
      columns={4}
      items={8}
      cardHeight="h-64"
    />
  );
}