import { describe, expect, test } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EmptyState, ErrorNotice, FilterNote, Metric, StatusBadge, TestingTypeTag, useMetricFilter } from './ui';
import { ApiError } from '../api/client';

function Tiles() {
  const filter = useMetricFilter<'failed'>();
  const rows = [{ name: 'login', status: 'failed' }, { name: 'search', status: 'passed' }];
  return (
    <>
      <Metric label="Failed" value={1} onClick={() => filter.toggle('failed')} active={filter.is('failed')} />
      <FilterNote label={filter.filter ? 'Failed' : null} onClear={() => filter.set(null)} />
      <ul>{rows.filter(r => !filter.filter || r.status === filter.filter).map(r => <li key={r.name}>{r.name}</li>)}</ul>
    </>
  );
}

describe('metric tiles', () => {
  test('a tile filters the list below it, and pressing it again shows everything', () => {
    render(<Tiles />);
    const tile = screen.getByRole('button', { name: /Failed/ });
    expect(tile).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);

    fireEvent.click(tile);
    expect(tile).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual(['login']);

    fireEvent.click(tile);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  test('a tile with nothing to filter stays a plain number', () => {
    render(<Metric label="Duration" value="3 min" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('status badge', () => {
  test('work in progress turns; a verdict does not', () => {
    const { rerender } = render(<StatusBadge status="running" />);
    expect(screen.getByTestId('status-spinner')).toBeInTheDocument();
    rerender(<StatusBadge status="queued" />);
    expect(screen.getByTestId('status-spinner')).toBeInTheDocument();
    rerender(<StatusBadge status="passed" />);
    expect(screen.queryByTestId('status-spinner')).toBeNull();
  });
});

/**
 * DESIGN.md: "Red appears only where something really failed." Colour on a metric tile is a
 * verdict, so it belongs to the number being non-zero and not to the label above it. Before
 * this rule the Test runs page showed a violet 0, a green 0 and a red 0 side by side, none
 * of which stood for anything that had happened.
 */
describe('a metric tile does not colour a zero', () => {
  const figure = (value: number | string) =>
    render(<Metric label="Failed" value={value} tone="bad" />).container
      .querySelector('.tabular-nums') as HTMLElement;

  test('a zero takes the neutral ink colour even when the caller asks for bad', () => {
    const el = figure(0);
    expect(el.className).toContain('text-ink');
    expect(el.className).not.toContain('text-bad');
  });

  test('a zero passed as a string is treated the same way', () => {
    expect(figure('0').className).not.toContain('text-bad');
  });

  test('a non-zero still takes the tone it was given, or the rule would hide real failures', () => {
    expect(figure(57).className).toContain('text-bad');
  });

  test('a formatted non-zero keeps its tone', () => {
    expect(figure('7,774').className).toContain('text-bad');
  });
});

/**
 * DESIGN.md's north star: "Proven numbers look different from unproven ones." A tile whose
 * figure opens the records behind it is set in the count face; a figure you can only take on
 * trust is not. Before this the two were indistinguishable and Martian Mono, which the design
 * system exists to carry, was loaded on every page and used nowhere.
 */
describe('a figure that opens its evidence is set apart from one that does not', () => {
  const figureOf = (el: HTMLElement) => el.querySelector('.tabular-nums') as HTMLElement;

  test('a tile that opens its records uses the count face', () => {
    const { container } = render(<Metric label="Failed" value={57} onClick={() => {}} />);
    expect(figureOf(container).className).toContain('font-count');
  });

  test('a tile with nothing to open does not', () => {
    const { container } = render(<Metric label="Failed" value={57} />);
    expect(figureOf(container).className).not.toContain('font-count');
  });
});

/**
 * unslop's visuals pass: an empty state is one of the few places in an app that earns a
 * visual, and it comes from the product's own world rather than from stock decoration.
 * QA NXT's object is the tagged exhibit, so an empty screen shows an empty one.
 */
describe('an empty state shows an empty exhibit', () => {
  test('it draws the tag with its ground, hole and torn edge', () => {
    const { container } = render(
      <EmptyState title="Nothing yet" description="Run discovery to fill this." />);
    const tag = container.querySelector('[aria-hidden] .bg-tag') as HTMLElement;
    expect(tag).not.toBeNull();
    expect(tag.style.borderLeftStyle).toBe('dashed');
    expect(tag.querySelector('.rounded-full')).not.toBeNull();
  });

  test('it is decoration, so it is hidden from assistive technology', () => {
    const { container } = render(
      <EmptyState title="Nothing yet" description="Run discovery to fill this." />);
    expect(container.querySelector('.bg-tag')!.closest('[aria-hidden]')).not.toBeNull();
  });

  test('the words still carry the meaning on their own', () => {
    render(<EmptyState title="Nothing yet" description="Run discovery to fill this." />);
    expect(screen.getByRole('heading', { name: 'Nothing yet' })).toBeInTheDocument();
  });
});

describe('an error the API explains', () => {
  test('shows what is wrong with each field, not only that something is', () => {
    // A nine-character password under a hint asking for twelve, refused with only the headline
    // "The registration details are not valid." — the reason was in the response and dropped.
    const error = new ApiError('The registration details are not valid.', 400, 'validation', 'ref-1',
      { password: ['The password must be at least 12 characters.'] });

    render(<ErrorNotice error={error} />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('The registration details are not valid.');
    expect(alert).toHaveTextContent('The password must be at least 12 characters.');
    expect(alert).toHaveTextContent('Reference: ref-1');
  });

  test('lists every field it names, once each', () => {
    const error = new ApiError('The registration details are not valid.', 400, 'validation', undefined, {
      email: ['A valid email address is required.'],
      password: ['The password must contain both letters and digits.'],
      confirm: ['The password must contain both letters and digits.']
    });

    render(<ErrorNotice error={error} />);

    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'A valid email address is required.',
      'The password must contain both letters and digits.'
    ]);
  });

  test('an error with no field detail shows only its headline', () => {
    render(<ErrorNotice error={new Error('The server could not be reached.')} />);

    expect(screen.getByRole('alert')).toHaveTextContent('The server could not be reached.');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });
});

describe('TestingTypeTag', () => {
  test('names the kind of testing, with the family in its title', () => {
    render(<TestingTypeTag type={{ name: 'Boundary values', group: 'Functional' }} />);
    const tag = screen.getByTestId('testing-type');
    expect(tag).toHaveTextContent('Boundary values');
    expect(tag).toHaveAttribute('title', 'Type of testing: Functional — Boundary values');
  });

  test('a security finding keeps the word Security in front of its area', () => {
    render(<TestingTypeTag type={{ name: 'Authentication', group: 'Security' }} />);
    expect(screen.getByTestId('testing-type')).toHaveTextContent('Security · Authentication');
  });

  test('plain Security is not doubled', () => {
    render(<TestingTypeTag type={{ name: 'Security', group: 'Security' }} />);
    expect(screen.getByTestId('testing-type')).toHaveTextContent(/^Security$/);
  });

  test('a record nothing describes gets no tag', () => {
    const { container } = render(<TestingTypeTag type={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
