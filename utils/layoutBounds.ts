export const MIN_AI_PANEL_WIDTH = 320;
export const DEFAULT_AI_PANEL_WIDTH = 380;
export const MAX_AI_PANEL_HARD_CAP = 820;
export const COLLAPSED_SIDEBAR_RAIL_WIDTH = 66;
export const MIN_MOBILE_LIKE_MAIN_WIDTH = 430;
export const AI_PANEL_GAP_AND_HANDLE_PX = 16;
export const RESERVED_MAIN_AND_RAIL = MIN_MOBILE_LIKE_MAIN_WIDTH + AI_PANEL_GAP_AND_HANDLE_PX; // 446px (bottom nav replaces sidebar < 768px)
export const SIDEBAR_AUTO_COLLAPSE_THRESHOLD = 920;
export const MAIN_PANE_COMPACT_THRESHOLD = 768;

export function computeMaxAiPanelWidth(viewportWidth: number): number {
    if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
        return 680;
    }
    return Math.max(
        MIN_AI_PANEL_WIDTH,
        Math.min(MAX_AI_PANEL_HARD_CAP, Math.floor(viewportWidth - RESERVED_MAIN_AND_RAIL))
    );
}

export function clampAiPanelWidthForViewport(requestedWidth: number, viewportWidth: number): number {
    const safeWidth = Number.isFinite(requestedWidth) ? Math.round(requestedWidth) : DEFAULT_AI_PANEL_WIDTH;
    return Math.max(MIN_AI_PANEL_WIDTH, Math.min(computeMaxAiPanelWidth(viewportWidth), safeWidth));
}

export function computeRemainingMainPaneWidth(viewportWidth: number, aiPanelWidth: number, isAiPanelOpen: boolean): number {
    if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 1024;
    if (!isAiPanelOpen) return viewportWidth;
    const clampedAi = clampAiPanelWidthForViewport(aiPanelWidth, viewportWidth);
    return Math.max(MIN_MOBILE_LIKE_MAIN_WIDTH, viewportWidth - clampedAi - AI_PANEL_GAP_AND_HANDLE_PX);
}

export function shouldAutoCollapseSidebarForAiPanel(
    viewportWidth: number,
    aiPanelWidth: number,
    isAiPanelOpen: boolean,
    isMobile: boolean
): boolean {
    if (isMobile || !isAiPanelOpen) return false;
    return computeRemainingMainPaneWidth(viewportWidth, aiPanelWidth, true) < SIDEBAR_AUTO_COLLAPSE_THRESHOLD;
}

export function isMainPaneCompactForAiPanel(
    viewportWidth: number,
    aiPanelWidth: number,
    isAiPanelOpen: boolean,
    isMobile: boolean
): boolean {
    if (isMobile || !isAiPanelOpen) return false;
    return computeRemainingMainPaneWidth(viewportWidth, aiPanelWidth, true) < MAIN_PANE_COMPACT_THRESHOLD;
}
