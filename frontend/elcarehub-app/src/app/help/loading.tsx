import { LoadingShell } from "@/components/ui/LoadingShell";

export default function HelpLoading() {
  return (
    <LoadingShell
      status="Loading help center"
      className="min-h-screen bg-gray-50 pt-24 pb-12 px-4 sm:px-6 lg:px-8"
    >
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="w-48 h-10 rounded-xl bg-gray-200" aria-hidden="true" />
        <div className="w-full h-6 rounded-lg bg-gray-200" aria-hidden="true" />
        <div className="space-y-6" aria-hidden="true">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-2xl bg-gray-200" />
          ))}
        </div>
      </div>
    </LoadingShell>
  );
}