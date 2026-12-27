import { lazy, Suspense, type ComponentProps } from "react";
const MapView = lazy(() =>
  import("./Map").then((m) => ({ default: m.Network })),
);
export function Network(props: ComponentProps<typeof MapView>) {
  return (
    <Suspense fallback={<div className="skeleton" aria-label="Loading map" />}>
      <MapView {...props} />
    </Suspense>
  );
}
