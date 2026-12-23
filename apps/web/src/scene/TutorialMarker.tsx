import { Html } from "@react-three/drei";
import { ArrowDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { TUTORIAL_PLACE } from "@/guide/tutorialPlace";
import { useAppStore } from "@/store/useAppStore";

/** Points at the road the tutorial asks for. It is a real button, so a keyboard can pick the road. */
export function TutorialMarker() {
  const visible = useAppStore(
    (s) => s.tutorialStep === "close_road" && s.selectedEdgeId !== TUTORIAL_PLACE.edgeId,
  );
  const selectEdge = useAppStore((s) => s.selectEdge);
  if (!visible) return null;
  const [x, y] = TUTORIAL_PLACE.pointXY;
  return (
    <Html position={[x, 1, -y]} zIndexRange={[10, 0]}>
      <Button
        onClick={() => selectEdge(TUTORIAL_PLACE.edgeId)}
        className="guide-ring min-h-11 -translate-x-1/2 -translate-y-full px-3 shadow-raised"
      >
        <ArrowDown aria-hidden="true" />
        {TUTORIAL_PLACE.road}
      </Button>
    </Html>
  );
}
