export interface ResolvedPalette {
  bg: string;
  panel: string;
  surface: string;
  bright: string;
  text: string;
  mut: string;
  dim: string;
  rule: string;
  rule2: string;
  select: string;
  link: string;
  fresh: string;
  mod: string;
  hot: string;
  risk: string;
}

export const DARK_PALETTE: ResolvedPalette = {
  bg: '#222126',
  panel: '#1B1A1F',
  surface: '#28272D',
  bright: '#FCFCFD',
  text: '#E5E8EB',
  mut: '#9BA5B0',
  dim: '#86919E',
  rule: '#3B3942',
  rule2: '#4A4852',
  select: '#B580BC',
  link: '#7EB1D4',
  fresh: '#7DAA9E',
  mod: '#F1B73A',
  hot: '#EF8A3C',
  risk: '#EE665F'
};

export const PRINT_LIGHT_PALETTE: ResolvedPalette = {
  bg: '#FFFFFF',
  panel: '#F8F9FA',
  surface: '#EEF0F2',
  bright: '#141317',
  text: '#222126',
  mut: '#5C6675',
  dim: '#646E7B',
  rule: '#D0D5DD',
  rule2: '#98A2B3',
  select: '#7E4384',
  link: '#3B5F8A',
  fresh: '#2F6E61',
  mod: '#8A5D00',
  hot: '#A74D1A',
  risk: '#C0392B'
};

export const CVD_PALETTE: ResolvedPalette = {
  ...DARK_PALETTE,
  select: '#CC79A7',
  link: '#56B4E9',
  fresh: '#009E73',
  mod: '#F0E442',
  hot: '#E69F00',
  risk: '#D55E00'
};

export type SvgThemeName = 'dark' | 'light' | 'cvd';

export function resolvePalette(theme: SvgThemeName = 'dark'): ResolvedPalette {
  if (theme === 'light') return PRINT_LIGHT_PALETTE;
  if (theme === 'cvd') return CVD_PALETTE;
  return DARK_PALETTE;
}

export function resolveToken(token: string, p: ResolvedPalette): string {
  switch (token) {
    case '--c-link': return p.link;
    case '--c-select': return p.select;
    case '--c-fresh': return p.fresh;
    case '--c-mod': return p.mod;
    case '--c-hot': return p.hot;
    case '--c-risk': return p.risk;
    case '--c-mut': return p.mut;
    default: return p.rule2;
  }
}

export function stripIllegalXmlChars(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      continue;
    }
    out += str[i];
  }
  return out;
}
