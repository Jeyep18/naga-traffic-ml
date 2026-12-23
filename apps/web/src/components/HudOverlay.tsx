import { BottomBar } from "@/components/hud/BottomBar";
import { Alerts, WalkPad } from "@/components/hud/Notices";
import { SidePanel } from "@/components/hud/SidePanel";
import { TopBar } from "@/components/hud/TopBar";
import { Suggestions } from "@/components/hud/Suggestions";
import { Tutorial } from "@/components/hud/Tutorial";
import { useMemo } from "react";

import type { DistrictBundle } from "@/data/schemas";

interface HudOverlayProps {
  bundle: DistrictBundle;
  renderedBuildings: number;
}

const LINK = "underline underline-offset-2 hover:text-foreground";

/** All controls that float over the map. */
export function HudOverlay({ bundle, renderedBuildings }: HudOverlayProps) {
  const { edges } = bundle.network;
  const edgeById = useMemo(() => new Map(edges.map((e) => [e.id, e])), [edges]);
  return (
    <div className="safe-hud-padding pointer-events-none fixed inset-0 z-20 flex flex-col gap-2">
      <TopBar bundle={bundle} renderedBuildings={renderedBuildings} />
      <Alerts />
      <div className="flex min-h-0 flex-1 flex-col-reverse justify-start gap-2 md:flex-row md:items-start md:justify-between">
        <SidePanel network={bundle.network} />
        <div className="flex flex-col items-start justify-between gap-2 md:order-first md:h-full">
          <Tutorial />
          <Suggestions edgeById={edgeById} />
          <WalkPad />
        </div>
      </div>
      <footer className="flex flex-col items-center gap-2">
        <BottomBar />
        <p className="pointer-events-auto rounded-md bg-card px-2 py-0.5 text-center text-xs text-muted-foreground">
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noreferrer"
            className={LINK}
          >
            © OpenStreetMap contributors
          </a>
          {bundle.scenery && (
            <>
              {" · "}
              <a
                href="https://sites.research.google/gr/open-buildings/temporal/"
                target="_blank"
                rel="noreferrer"
                className={LINK}
              >
                <span className="hidden sm:inline">Heights: </span>Google Open Buildings (CC BY 4.0)
              </a>
            </>
          )}
          {" · "}
          Learning simulation, not a traffic forecast
        </p>
      </footer>
    </div>
  );
}
