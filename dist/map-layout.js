export function overviewCamera(map, bounds, padding) {
  const unpadded = { top: 0, right: 0, bottom: 0, left: 0 };
  map.stop();
  map.setPadding(unpadded);
  return { ...map.cameraForBounds(bounds, { padding }), padding: unpadded };
}

export function sidePanelPadding(width, road, panel) {
  const gutter = panel.left - road.right;
  if (gutter >= 80) return { top: Math.max(24, road.top), bottom: 64, left: road.right + 8, right: width - panel.left + 8 };
  return { top: Math.max(24, road.bottom + 12), bottom: 32, left: 24, right: width - panel.left + 12 };
}
