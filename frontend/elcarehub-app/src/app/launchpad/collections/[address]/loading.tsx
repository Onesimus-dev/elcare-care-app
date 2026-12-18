export default function CollectionDetailLoading() {
  return (
    <div className="min-h-screen bg-brand-50/20 pt-24 pb-12 px-4">
      <div className="max-w-7xl mx-auto">
        <div className="h-6 mb-8" aria-hidden="true" />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-8">
            <div className="bg-white rounded-3xl p-12 min-h-[18rem]" aria-hidden="true" />
            <div className="bg-white rounded-3xl p-8 min-h-[16rem]" aria-hidden="true" />
          </div>
          <div className="bg-white rounded-3xl p-8 h-fit min-h-[14rem]" aria-hidden="true" />
        </div>
        <p role="status" aria-live="polite" className="sr-only">
          Loading collection details…
        </p>
      </div>
    </div>
  );
}
