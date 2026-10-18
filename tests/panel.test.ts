import { describe, expect, it, vi } from 'vitest';
import { PANEL_PAGE, setupToolbarPanel } from '../lib/panel';

const quiet = () => vi.spyOn(console, 'info').mockImplementation(() => undefined);

describe('toolbar panel setup', () => {
  it('opens the side panel from the icon when the API works, and sets no popup', async () => {
    const setPanelBehavior = vi.fn().mockResolvedValue(undefined);
    const setPopup = vi.fn().mockResolvedValue(undefined);
    await expect(setupToolbarPanel({ sidePanel: { setPanelBehavior }, action: { setPopup } })).resolves.toBe('side-panel');
    expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true });
    expect(setPopup).not.toHaveBeenCalled();
  });

  it('falls back to a popup with the same page when chrome.sidePanel is missing (Arc)', async () => {
    quiet();
    const setPopup = vi.fn().mockResolvedValue(undefined);
    await expect(setupToolbarPanel({ sidePanel: undefined, action: { setPopup } })).resolves.toBe('popup');
    expect(setPopup).toHaveBeenCalledWith({ popup: 'sidepanel.html' });
    expect(PANEL_PAGE).toBe('sidepanel.html');
  });

  it('falls back when the API exists but has no setPanelBehavior', async () => {
    quiet();
    const setPopup = vi.fn().mockResolvedValue(undefined);
    await expect(setupToolbarPanel({ sidePanel: {}, action: { setPopup } })).resolves.toBe('popup');
    expect(setPopup).toHaveBeenCalledWith({ popup: 'sidepanel.html' });
  });

  it('falls back when setPanelBehavior rejects', async () => {
    quiet();
    const setPopup = vi.fn().mockResolvedValue(undefined);
    const setPanelBehavior = vi.fn().mockRejectedValue(new Error('Not supported'));
    await expect(setupToolbarPanel({ sidePanel: { setPanelBehavior }, action: { setPopup } })).resolves.toBe('popup');
    expect(setPopup).toHaveBeenCalledWith({ popup: 'sidepanel.html' });
  });

  it('falls back when setPanelBehavior throws synchronously', async () => {
    quiet();
    const setPopup = vi.fn().mockResolvedValue(undefined);
    const setPanelBehavior = vi.fn(() => {
      throw new Error('Unknown API');
    });
    await expect(setupToolbarPanel({ sidePanel: { setPanelBehavior }, action: { setPopup } })).resolves.toBe('popup');
    expect(setPopup).toHaveBeenCalledWith({ popup: 'sidepanel.html' });
  });
});
