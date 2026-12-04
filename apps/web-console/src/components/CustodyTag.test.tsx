import { describe, expect, test } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { CustodyTag } from './CustodyTag';

/**
 * DESIGN.md: "Proven numbers look different from unproven ones", "Do put every
 * evidence-backed count in a custody tag and link it to its proof", and "Any figure without
 * evidence must use this, never a tag."
 */
describe('the custody tag', () => {
  const backed = () => render(
    <CustodyTag label="Failed" value={57} onOpen={() => {}} />).container.firstElementChild!;
  const unbacked = () => render(
    <CustodyTag label="Failed" value={57} />).container.firstElementChild!;

  test('a figure with proof behind it is a tag, and a control that opens it', () => {
    const el = backed();
    expect(el.getAttribute('data-custody')).toBe('backed');
    expect(el.tagName).toBe('BUTTON');
    expect(el.className).toContain('bg-tag');
  });

  test('its leading edge is dashed and the rest of the border is not', () => {
    const el = backed() as HTMLElement;
    expect(el.style.borderLeftStyle).toBe('dashed');
    expect(el.className).toContain('border-solid');
  });

  test('it carries the punched hole', () => {
    expect(backed().querySelector('[aria-hidden].rounded-full')).not.toBeNull();
  });

  test('its count is set in the count face', () => {
    expect(backed().querySelector('.font-count')).not.toBeNull();
  });

  test('a figure with no proof is not a tag, is not a control, and says so', () => {
    const el = unbacked();
    expect(el.getAttribute('data-custody')).toBe('unbacked');
    expect(el.tagName).not.toBe('BUTTON');
    expect(el.className).toContain('border-dashed');
    expect(el.className).toContain('border-unbacked');
    expect(el.className).not.toContain('bg-tag');
    expect(el.querySelector('.text-unbacked')).not.toBeNull();
    expect(el.querySelector('.font-count')).toBeNull();
    expect(el.querySelector('[aria-hidden].rounded-full')).toBeNull();
  });

  test('opening the tag reaches its records', () => {
    let opened = 0;
    const { container } = render(
      <CustodyTag label="Failed" value={57} onOpen={() => { opened++; }} />);
    fireEvent.click(container.querySelector('button')!);
    expect(opened).toBe(1);
  });

  test('its accessible name keeps the visible label, with the action as a hint', () => {
    // WCAG 2.5.3. An aria-label of "Show only failed" would replace the name entirely, so
    // somebody saying "Failed" to a speech driver would match nothing on the screen.
    const el = backed();
    expect(el.getAttribute('aria-label')).toBeNull();
    expect(el.textContent).toContain('Failed');
    expect(el.getAttribute('title')).toBe('Open the records behind this figure');
  });

  test('the action it performs is offered as the hint when the caller gives one', () => {
    const { container } = render(
      <CustodyTag label="Failed" value={57} onOpen={() => {}} openLabel="Show only failed" />);
    expect(container.firstElementChild!.getAttribute('title')).toBe('Show only failed');
  });
});
