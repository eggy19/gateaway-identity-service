import { roleCodeFromName } from './role-code';

describe('roleCodeFromName (BR-RL-02, T-05)', () => {
  it('upper-cases and replaces separators', () => {
    expect(roleCodeFromName('Apoteker + Kasir', new Set())).toBe('APOTEKER_KASIR');
    expect(roleCodeFromName('  gudang  pusat ', new Set())).toBe('GUDANG_PUSAT');
  });

  it('adds _2, _3 on clash', () => {
    expect(roleCodeFromName('Gudang', new Set(['GUDANG']))).toBe('GUDANG_2');
    expect(roleCodeFromName('Gudang', new Set(['GUDANG', 'GUDANG_2']))).toBe('GUDANG_3');
  });

  it('falls back to ROLE for names without latin characters', () => {
    expect(roleCodeFromName('薬剤師', new Set())).toBe('ROLE');
    expect(roleCodeFromName('薬剤師', new Set(['ROLE']))).toBe('ROLE_2');
  });

  it('keeps the code within 50 characters, suffix included', () => {
    const code = roleCodeFromName('A'.repeat(80), new Set(['A'.repeat(50)]));
    expect(code).toHaveLength(50);
    expect(code.endsWith('_2')).toBe(true);
  });
});
