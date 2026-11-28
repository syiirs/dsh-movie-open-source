import { computed, ref } from 'vue';

type CompanionInfo = {
  interfaces: { name: string; address: string }[];
  address?: string;
  pair?: { code: string; expires: number };
  devices: { id: string; name: string }[];
};

type DesktopWindow = Window & {
  __DSH_DESKTOP__?: boolean;
  __DSH_DOWNLOAD_RIFE__?: boolean;
  chrome?: { webview?: Pick<EventTarget, 'addEventListener'> & { postMessage(message: string): void } };
  dshElectron?: {
    messages: { post(message: string): Promise<void>; listen(callback: (data: any) => void): void };
    play(url: string): Promise<void>;
    companion(action: string, value?: string): Promise<CompanionInfo>;
  };
};

const host = typeof window === 'undefined' ? undefined : window as DesktopWindow;
const electron = host?.dshElectron;
export const isDesktop = !!electron || (host?.__DSH_DESKTOP__ === true && !!host.chrome?.webview);
export const companionDesktop = electron?.companion;

function send(message: string): void {
  if (electron) void electron.messages.post(message).catch(() => {});
  else if (isDesktop) host?.chrome?.webview?.postMessage(message);
}

function listen(handler: (data: any) => void): void {
  if (electron) electron.messages.listen(handler);
  else if (isDesktop) host?.chrome?.webview?.addEventListener('message', event => handler((event as MessageEvent).data));
}

export type DesktopPage = 'net' | 'all' | 'recent' | 'history' | 'settings';
export type DesktopAction = 'open-cloud' | 'import-cloud' | 'copy-cloud-password' | 'check-updates' | 'rife-status' | 'prepare-rife';

export function postDesktop(message: DesktopAction | 'theme-dark' | 'theme-light') {
  send(message);
}

export function openPlayback(uri: string): void {
  if (electron) void electron.play(uri).catch(() => {});
  else location.href = uri;
}

export function saveDesktopConfig(document: unknown): void {
  send('save-config:' + JSON.stringify(document));
}

export function onCloudProfilesUpdated(handler: () => void): void {
  listen(data => {
    if (data === 'cloud-profiles-updated') handler();
  });
}

type UpdateDownload = { version: string; percent: number };
export const updateDownload = ref<UpdateDownload | null>(null);
if (electron) {
  listen(data => {
    if (data?.type !== 'update-download') return;
    const progress = data.download;
    updateDownload.value = typeof progress?.version === 'string' && Number.isFinite(progress.percent)
      ? { version: progress.version, percent: Math.max(0, Math.min(100, progress.percent)) }
      : null;
  });
}

export const usesOptionalRife = isDesktop && (!!electron || host?.__DSH_DOWNLOAD_RIFE__ === true);
type RifeState = 'missing' | 'downloading' | 'ready' | 'failed';
export const rifeState = ref<RifeState>(usesOptionalRife ? 'missing' : 'ready');
export const rifeReady = computed(() => rifeState.value === 'ready');
export const rifePercent = ref(0);
export const rifeError = ref('');
let pending: Promise<boolean> | undefined;
let settle: ((success: boolean) => void) | undefined;

if (usesOptionalRife) {
  listen(data => {
    if (data?.type !== 'rife-component' || !['missing', 'downloading', 'ready', 'failed'].includes(data.state)) return;
    rifeState.value = data.state;
    rifePercent.value = Number.isFinite(data.percent) ? data.percent : 0;
    rifeError.value = typeof data.error === 'string' ? data.error : '';
    if (data.state === 'ready' || data.state === 'failed') {
      settle?.(data.state === 'ready');
      settle = undefined;
      pending = undefined;
    }
  });
  postDesktop('rife-status');
}

export function prepareRife(): Promise<boolean> {
  if (rifeReady.value) return Promise.resolve(true);
  if (pending) return pending;
  pending = new Promise(resolve => { settle = resolve; });
  postDesktop('prepare-rife');
  return pending;
}
