import { describe, expect, test } from 'vitest';
import { render } from '@testing-library/react';
import { Icon, ICONS } from './Icon';

/**
 * The console has one icon set, at one size and one stroke. Before it existed, `✓` and `✕`
 * were text glyphs drawn by whatever fallback face the reader's machine supplied, at whatever
 * size they inherited.
 */
describe('the icon set', () => {
  const svgOf = (name: keyof typeof ICONS) =>
    render(<Icon name={name} />).container.querySelector('svg') as SVGElement;

  test('every icon renders at one size and one stroke', () => {
    for (const name of Object.keys(ICONS) as (keyof typeof ICONS)[]) {
      const svg = svgOf(name);
      expect(svg.getAttribute('width')).toBe('16');
      expect(svg.getAttribute('height')).toBe('16');
      expect(svg.getAttribute('stroke-width')).toBe('1.5');
    }
  });

  test('an icon takes its colour from the class it is given, never its own', () => {
    const svg = render(<Icon name="check" className="text-good" />)
      .container.querySelector('svg') as SVGElement;
    expect(svg.getAttribute('class')).toContain('text-good');
    // currentColor, so it inherits rather than painting itself.
    expect(svg.getAttribute('stroke')).toBe('currentColor');
  });

  test('a decorative icon is hidden from a screen reader', () => {
    expect(svgOf('check').getAttribute('aria-hidden')).toBe('true');
  });

  test('an icon that carries the meaning alone is announced instead', () => {
    const svg = render(<Icon name="cross" title="Failed" />)
      .container.querySelector('svg') as SVGElement;
    expect(svg.getAttribute('aria-hidden')).toBeNull();
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('Failed');
  });
});
