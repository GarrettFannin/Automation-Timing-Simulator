import { getViewportForBounds, type ReactFlowInstance, type useReactFlowStoreApi } from "@xyflow/react";

/**
 * Zoom to and center these boxes (picked in a table), at most 100 %. Computed here and set directly: React Flow's
 * own fitView waits for the next change of the nodes, so it showed the box picked before.
 */
export function zoomTo(rf: ReactFlowInstance<any, any>, store: ReturnType<typeof useReactFlowStoreApi>, ids: string[]) {
  const known = ids.filter((id) => rf.getNode(id));
  if (!known.length) return;
  const { width, height } = store.viewportStore.getState();
  const { minZoom } = store.optionsStore.getState();
  if (!width || !height) return;
  const bounds = rf.getNodesBounds(known);
  const vp = getViewportForBounds(bounds, width, height, minZoom, 1, 0.3);
  void rf.setViewport(vp, { duration: 250 });
}
