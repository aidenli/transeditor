export function isValidHexColor(value: string): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  return /^[0-9a-fA-F]{3}$/.test(hex) || /^[0-9a-fA-F]{6}$/.test(hex);
}

export function normalizeHexColor(value: string, fallback = '#FDE68A'): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (/^[0-9a-fA-F]{6}$/.test(hex)) return `#${hex.toUpperCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    let expanded = '#';
    for (const ch of hex) expanded += ch + ch;
    return expanded.toUpperCase();
  }
  return fallback;
}
