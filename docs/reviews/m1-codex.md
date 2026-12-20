# M1 World independent review

Reviewed the uncommitted `milestone/m1-world` working tree against AGENTS.md, ADR 0001, DESIGN.md, the M1 handoff and QA report. Line references describe the reviewed tree.

## Critical

No critical findings.

## High

1. **Non-road ways enter the drivable graph.** `pipeline/src/naga_pipeline/builder.py:371–391` loads the mixed XML into OSMnx, simplifies it, then substitutes `unclassified` for a missing highway tag. In the cached XML rebuild, 48 directed edges referenced ways without a highway tag, including building, amenity and waterway geometry. For example, e226 points to way 795855560. Filter to explicitly drivable highway edges **before** simplification and remove isolated vertices. Keep the mixed XML for visual features. Add a fixture where a building shares nodes with a road and verify every exported way is drivable.

2. **Direction and provenance are wrong on real edges.** `pipeline/src/naga_pipeline/builder.py:528–534` treats OSMnx's normalized boolean as proof of an explicit tag. In the rebuild, 1,426 edges marked `osm` referenced ways without `oneway`. A reverse edge on any way also cancels an explicit one-way, affecting e227, e229, e987 and e1007. Preserve source-tag presence by way ID before simplification, separate missing and explicit values during merging, and use the way's normalized direction independently of parallel ways. Test missing, explicit no, reversed and paired one-way roads.

3. **Signal proximity duplicates OSM controls.** `pipeline/src/naga_pipeline/builder.py:447–460` assigns one signal to every qualifying node within 18 m. Only 6 of 18 nodes labeled OSM had matching signal IDs in the XML. Preserve direct matches, assign an orphan signal at most once if needed, and mark proximity inference estimated. Test two nearby junctions with one tagged node and refresh displayed counts.

4. **Lane merges lack conflict pairs.** `pipeline/src/naga_pipeline/builder.py:267–270,301–312` skips all movements sharing an incoming edge, even across lanes. The rebuild had 17 missing merge pairs. At n254709344, e1214 lanes 0 and 1 both feed e188 lane 0. Compare distinct incoming lanes and assert symmetric conflicts for a two-to-one merge. Separately, 42 phases permit at least one declared conflicting pair (`builder.py:317–339`). Explicitly require conflict checks before entry for permissive greens, or split protected phases. M1 has no vehicle runtime to verify arbitration.

5. **Roofs and water face downward.** `apps/web/src/scene/geometryBuilders.ts:219–229,303–315` swaps the final two vertices after triangulation. A square through each builder yielded a geometric Y normal of −1 and zero hits from above with the default front-sided material used at `apps/web/src/scene/NagaScene.tsx:513–515,556–569`. Supplied upward normals cannot prevent face culling. Emit indices in triangulator order. Test upward face cross products for both input windings and recheck the river and roofs from above.

6. **The data middleware does not enforce directory containment.** `apps/web/vite.config.ts:27–43,58–62` accepts resolved sibling paths whose names begin with the same directory prefix and follows filesystem links without checking their destination. Dev and preview are intended for LAN use. Restrict requests and build copies to the three intended district files, verify canonical paths remain under the canonical data directory, and test sibling-prefix and link rejection. This is a source finding. No outside file was requested.

## Medium

7. **Derived values appear as measured or lack provenance.** `pipeline/src/naga_pipeline/builder.py:143–180,334–345,535–559` marks a floor-count conversion as OSM height (85 of 86 OSM heights lacked a height tag). It also expands a single shared lane to one per direction on 30 edges and labels both OSM. Default widths, setbacks and generated signal timings lack explicit sources. Mark inferred results estimated, preserve raw observations separately where useful, and expose width and timing sources in `apps/web/src/components/HudOverlay.tsx:91–94,127–137`. Correct the levels-only expectation at `pipeline/tests/test_pipeline.py:195–200`.

8. **Connectivity is checked too early.** `pipeline/src/naga_pipeline/builder.py:415–418,524–526` chooses the largest strongly connected component before dropping sub-meter edges. A short bridge can leave disconnected nodes and invalid POI destinations. `pipeline/src/naga_pipeline/projection.py:37–43` also fabricates a one-meter segment for coincident endpoints. Reject degenerate edges before component selection and validate the final nonempty graph with a short-bridge fixture. The current XML rebuild passed final strong connectivity.

9. **Clipping drops entire crossing ways.** `pipeline/src/naga_pipeline/extractor.py:384–389,531–532` requires an interior vertex and every reference within the padding. A long road or river with one distant endpoint disappears, as can a crossing with both endpoints outside. Resolve missing references for candidate ways and clip by geometric intersection, preserving separate runs on reentry. Test both cases in a small PBF fixture. The existing tests start from XML. The cause of the reported river gap remains unverified.

10. **Map validation permits inconsistent or excessive geometry.** `apps/web/src/data/schemas.ts:47–67,179–183` omits the producer's six-lane limit and accepts mismatched segment arrays and district files. The marking loop at `apps/web/src/scene/geometryBuilders.ts:123–129` scales directly with lane count. Mirror producer bounds, require one length and unit per segment, and reject mismatched district IDs or generation stamps. Test malformed bundles. Bound and scroll validation details at `apps/web/src/components/StatusScreens.tsx:45–66` so a long error cannot push Retry beyond the non-scrolling viewport.

11. **Picking selects the wrong direction.** `apps/web/src/scene/geometryBuilders.ts:326–356` measures centerline distance even though two-way ribbons are offset. In a reversed-edge pair, clicks 2 m on either side selected the first edge. Map the hit triangle to its directed edge at `apps/web/src/scene/NagaScene.tsx:531–539` and use offset-aware distance for ground fallback. Test both halves independently.

12. **WebGL 1 bypasses the fallback.** `apps/web/src/scene/webglSupport.ts:8–12` accepts WebGL 1, while the installed Three.js renderer requests WebGL 2 only. Require WebGL 2 and route actual renderer initialization errors to the existing fallback at `apps/web/src/App.tsx:54–56`. Test a WebGL 1-only context and a failed second allocation.

13. **Held controls can stick.** `apps/web/src/scene/NagaScene.tsx:349–377,405–442` keys zoom by the modifier-dependent character. Releasing Shift before the plus key can leave `+` held when keyup reports `=`. At `apps/web/src/components/HudOverlay.tsx:307–389`, switching modes during a hold can remove the button before release while overview still consumes the movement. Track physical zoom keys consistently, clear held movement on mode changes and lost pointer capture, and ignore D-pad state outside Street. Test both release sequences.

## Low

14. **Camera mode state and keyboard behavior differ from the design.** `apps/web/src/components/HudOverlay.tsx:197–214` communicates selection visually only. `apps/web/src/scene/NagaScene.tsx:303–325,367–373` animates keyboard mode changes unless reduced motion is enabled. Add `aria-pressed` and pass an immediate transition flag for keyboard shortcuts. Use the specified opaque, offset focus outline at `apps/web/src/components/ui/button.tsx:7`.

## Verification and verdict

I rebuilt the cached XML in memory (638 nodes, 1,521 edges), compared source tags and movements, and ran isolated Three.js geometry and picking checks. I found explicit cleanup for merged geometries and visible attribution, a non-forecast disclaimer and 44 px button sizing in the loaded HUD. I did not read the generated JSON bodies, reclip the national PBF, run the full suites, measure GPU memory or repeat browser and physical-device QA.

**Changes requested.** Correct the drivable graph, provenance, conflicts, face winding and data serving boundary before accepting M1. Regenerate the bundle and reconcile the handoff counts after pipeline corrections.
