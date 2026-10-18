export interface PanelApi {
  /** `chrome.sidePanel`. Missing in browsers that do not implement it (some Chromium forks, for example Arc). */
  sidePanel?: { setPanelBehavior?: (behavior: { openPanelOnActionClick: boolean }) => Promise<void> };
  action: { setPopup: (details: { popup: string }) => Promise<void> };
}

export const PANEL_PAGE = 'sidepanel.html';

/**
 * Makes the toolbar icon open the UI. With a working side panel API the icon opens the side panel (and any popup left by
 * an earlier failed start is cleared). If the API is missing or throws, the same page opens as a popup instead.
 */
export async function setupToolbarPanel(api: PanelApi): Promise<'side-panel' | 'popup'> {
  try {
    if (typeof api.sidePanel?.setPanelBehavior !== 'function') throw new Error('chrome.sidePanel is not available');
    await api.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    // An earlier start may have failed and set the popup: clear it, or the popup would win over the side panel.
    await api.action.setPopup({ popup: '' });
    return 'side-panel';
  } catch (error) {
    console.info('AI Text Marker: no side panel here, the toolbar icon opens a popup instead.', error);
    await api.action.setPopup({ popup: PANEL_PAGE });
    return 'popup';
  }
}
