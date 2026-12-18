import { StableLoadingShell } from "@/components/loading/StableLoadingShell";

export default function LaunchpadAdminLoading() {
  return (
    <StableLoadingShell
      label="Loading launchpad admin"
      header={{ icon: true, titleWidth: "w-56", subtitleWidth: "w-40" }}
      summaryGrid={{ columns: 4, count: 4, itemHeight: "h-24" }}
    />
  );
}