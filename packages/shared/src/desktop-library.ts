export type Drive = 'baidu' | 'quark';
export type LibrarySource = 'all' | Drive;
export type LibraryProgress = {
  phase: 'idle' | 'loading' | 'ready' | 'connect' | 'error';
  message?: string;
  updatedAt?: string;
  count?: number;
};
export type LibraryStatus = Record<LibrarySource, LibraryProgress>;
export type DesktopPreferences = { theme: 'dark' | 'light'; interpolation: 'auto' | 'on' | 'off'; height: number };
