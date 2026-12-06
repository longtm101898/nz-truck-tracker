export function sidePanelPadding(width, road, panel) {
  const gutter = panel.left - road.right;
  if (gutter >= 80) return { top: Math.max(24, road.top), bottom: 64, left: road.right + 8, right: width - panel.left + 8 };
  return { top: Math.max(24, road.bottom + 12), bottom: 32, left: 24, right: width - panel.left + 12 };
}
