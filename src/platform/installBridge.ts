/**
 * The part of the VIDAA install check that ships in the startup bundle: it only looks for the firmware bridges.
 * The installer itself (`vidaaInstall.ts`) and its screen load on demand, on TVs where one exists.
 */
export type Bridge = 'HiUtils' | 'WebSDK' | 'Hisense.File';
/** Added to the installed URL, so a start from the launcher can be told apart from the TV browser. */
export const LAUNCH_PARAMETER = 'source';
export const LAUNCH_VALUE = 'vidaa-app';

interface FileBridge { read?: unknown; write?: unknown }
interface BridgeGlobals { HiUtils_createRequest?: unknown; WebSDK_createFileRequest?: unknown; Hisense?: { File?: FileBridge } }

export function installBridges(): Bridge[] {
  const tv = window as unknown as BridgeGlobals, found: Bridge[] = [];
  if (typeof tv.HiUtils_createRequest === 'function') found.push('HiUtils');
  if (typeof tv.WebSDK_createFileRequest === 'function') found.push('WebSDK');
  let file: FileBridge | undefined;
  // Some firmwares expose Hisense through getters that throw outside the TV.
  try { file = tv.Hisense?.File; } catch { file = undefined; }
  // As the reference store does, the object's presence is enough: some native bindings do not report as functions.
  if (file && typeof file === 'object' || typeof file === 'function') found.push('Hisense.File');
  return found;
}

export function launchedFromLauncher(search = window.location.search) {
  return new URLSearchParams(search).get(LAUNCH_PARAMETER) === LAUNCH_VALUE;
}

/** Whether loading the installer is worth it: a TV browser that can write the launcher list, not the installed app. */
export const mayOfferInstall = () => !launchedFromLauncher() && installBridges().length > 0;
