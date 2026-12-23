import { useEffect, useMemo } from "react";

import { buildCrosswalkGeometry, createRoadPaintMaterial } from "@/scene/crosswalkPaint";
import { useAppStore } from "@/store/useAppStore";

/** Painted crosswalks and stop lines, taken from the running simulation. */
export function CrosswalkLayer() {
  const paint = useAppStore((s) => s.streetPaint);
  const geometry = useMemo(() => (paint ? buildCrosswalkGeometry(paint) : null), [paint]);
  const material = useMemo(() => createRoadPaintMaterial(), []);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  if (!geometry) return null;
  return <mesh geometry={geometry} material={material} receiveShadow raycast={() => null} />;
}
