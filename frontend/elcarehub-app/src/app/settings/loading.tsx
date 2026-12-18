import { PageLoadingShell } from "@/components/ui/PageLoadingShell";

export default function SettingsLoading() {
  return (
    <PageLoadingShell
      maxWidth="max-w-2xl"
      headerHeight="h-10"
      headerWidth="w-40"
      rows={3}
      rowHeight="h-32"
    />
  );
}