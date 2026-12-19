export default function ProfileLoading() {
  return (
    <div
      className="min-h-screen bg-gray-50 pt-24 pb-12 px-4 sm:px-6 lg:px-8"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading profile…</span>
      <div className="max-w-7xl mx-auto space-y-8">
        <div className="flex items-center gap-6" aria-hidden="true">
          <div className="w-20 h-20 rounded-full bg-gray-200" />
          <div className="space-y-2">
            <div className="w-48 h-6 rounded-lg bg-gray-200" />
            <div className="w-32 h-4 rounded-lg bg-gray-200" />
          </div>
        </div>
        <div
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6"
          aria-hidden="true"
        >
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="h-56 rounded-2xl bg-gray-200" />
          ))}
        </div>
      </div>
    </div>
  );
}