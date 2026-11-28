export type DefaultInterpolation = 'auto' | 'on' | 'off';

export function interpolationPreference(): DefaultInterpolation {
  const value = localStorage.getItem('dshv2_interp_default');
  return value === 'on' || value === 'off' ? value : 'auto';
}

export function preferredHeight(): number {
  return Number(localStorage.getItem('dshv2_preferred_height')) || 0;
}
