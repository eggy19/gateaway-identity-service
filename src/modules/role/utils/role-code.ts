const MAX_CODE_LENGTH = 50;

/**
 * Role code from its name (BR-RL-02, T-05): upper case, non-alphanumerics -> `_`, max 50,
 * `_2`, `_3`… on clash; a name with no latin letters/digits becomes `ROLE`, `ROLE_2`, …
 */
export function roleCodeFromName(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .normalize('NFKD')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, MAX_CODE_LENGTH) || 'ROLE';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `_${n}`;
    const candidate = base.slice(0, MAX_CODE_LENGTH - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}
