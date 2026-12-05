import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { WorkflowStepper, type Stage } from './WorkflowStepper';

/**
 * The stepper's only job is to be true. A stage marked done because the screen exists
 * rather than because the records say it happened would be worse than no stepper: it would
 * tell a first-time user they had finished something they had not started.
 */
const stages: Stage[] = [
  { label: 'Projects', to: '/projects', state: 'done', detail: '1 project' },
  { label: 'Applications', to: '/applications', state: 'current', detail: '0 applications' },
  { label: 'Security', to: '/security', state: 'attention', detail: '2 open findings' },
  { label: 'Coverage', to: '/coverage', state: 'todo', detail: 'nothing measured' }
];
const show = (next?: Parameters<typeof WorkflowStepper>[0]['nextAction']) =>
  render(<MemoryRouter><WorkflowStepper stages={stages} nextAction={next} /></MemoryRouter>);

describe('the workflow stepper', () => {
  test('every stage is a link to its screen, carrying what the records say', () => {
    show();
    expect(screen.getByRole('link', { name: /Projects/ })).toHaveAttribute('href', '/projects');
    expect(screen.getByText('1 project')).toBeInTheDocument();
    expect(screen.getByText('nothing measured')).toBeInTheDocument();
  });

  test('the current stage is marked for assistive technology, and only that one', () => {
    const { container } = show();
    const marked = [...container.querySelectorAll('[aria-current="step"]')];
    expect(marked).toHaveLength(1);
    expect(marked[0]).toHaveTextContent('Applications');
  });

  test('a done stage shows a check rather than its number', () => {
    const { container } = show();
    const first = container.querySelectorAll('li')[0]!;
    expect(first.querySelector('svg')).not.toBeNull();
    expect(first).not.toHaveTextContent(/^1Projects/);
  });

  test('a stage not yet started is not dressed as finished', () => {
    const { container } = show();
    const last = container.querySelectorAll('li')[3]!;
    expect(last.querySelector('svg')).toBeNull();
    expect(last).toHaveTextContent('4');
  });

  test('the next action names one thing and links to it', () => {
    show({ label: 'Go to Applications', to: '/applications', why: '0 applications' });
    const link = screen.getByRole('link', { name: 'Go to Applications' });
    expect(link).toHaveAttribute('href', '/applications');
    // Scoped to the next-action line: "0 applications" is also the stage's own detail, so
    // an unscoped match would pass whether or not the reason was rendered here at all.
    const line = link.closest('p')!;
    expect(line).toHaveTextContent('Next:');
    expect(line).toHaveTextContent('0 applications');
  });

  test('with nothing to do next, no next line is drawn', () => {
    show();
    expect(screen.queryByText(/Next:/)).toBeNull();
  });
});
