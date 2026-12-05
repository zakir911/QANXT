import { describe, expect, test } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Breadcrumbs, ConfirmDialog, SkeletonTable, Toasts, Tooltip } from './feedback';

const inRouter = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('a skeleton stands in for content without reading it out', () => {
  test('the scaffold is hidden from assistive technology', () => {
    const { container } = render(<SkeletonTable rows={3} columns={4} />);
    for (const bar of container.querySelectorAll('.bg-line\\/70')) {
      expect(bar.closest('[aria-hidden]')).not.toBeNull();
    }
  });

  test('a reader is told it is loading, once', () => {
    render(<SkeletonTable label="Loading test cases" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading test cases');
  });
});

describe('a tooltip reaches a keyboard', () => {
  test('focus opens it, not only hover', () => {
    render(<Tooltip text="A test that was selected but never ran.">Blocked</Tooltip>);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(screen.getByText('Blocked'));
    expect(screen.getByRole('tooltip')).toHaveTextContent('never ran');
  });

  test('escape closes it', () => {
    render(<Tooltip text="Definition">Term</Tooltip>);
    fireEvent.focus(screen.getByText('Term'));
    fireEvent.keyDown(screen.getByText('Term'), { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

describe('a destructive action is confirmed, not just clicked', () => {
  const open = (extra: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) => {
    const calls = { confirmed: 0, cancelled: 0 };
    render(<ConfirmDialog open title="Delete the project" body="This cannot be undone."
                          onConfirm={() => { calls.confirmed++; }}
                          onCancel={() => { calls.cancelled++; }} {...extra} />);
    return calls;
  };

  test('it is a modal dialog with an accessible name', () => {
    open();
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('dialog', { name: 'Delete the project' })).toBeInTheDocument();
  });

  test('escape cancels rather than confirming', () => {
    const calls = open();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(calls.cancelled).toBe(1);
    expect(calls.confirmed).toBe(0);
  });

  test('with a phrase to type, confirming is disabled until it matches exactly', () => {
    open({ confirmPhrase: 'northwind-bank', confirmLabel: 'Delete' });
    const button = screen.getByRole('button', { name: 'Delete' });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'northwind' } });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'northwind-bank' } });
    expect(button).toBeEnabled();
  });

  test('closed, it renders nothing at all', () => {
    render(<ConfirmDialog open={false} title="x" body="y" onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('breadcrumbs say where this page sits', () => {
  test('the last crumb is the page and is not a link', () => {
    inRouter(<Breadcrumbs trail={[{ label: 'Test runs', to: '/runs' }, { label: 'Nightly' }]} />);
    expect(screen.getByRole('link', { name: 'Test runs' })).toHaveAttribute('href', '/runs');
    const current = screen.getByText('Nightly');
    expect(current).toHaveAttribute('aria-current', 'page');
    expect(current.tagName).not.toBe('A');
  });
});

describe('a notice is announced, and an error waits to be read', () => {
  test('a failure is an alert; a success is a status', () => {
    render(<Toasts notices={[{ id: 1, tone: 'bad', text: 'Could not save' },
                             { id: 2, tone: 'good', text: 'Saved' }]} onDismiss={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save');
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
  });

  test('it can be dismissed', () => {
    let dismissed = 0;
    render(<Toasts notices={[{ id: 1, tone: 'bad', text: 'Could not save' }]}
                   onDismiss={() => { dismissed++; }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(dismissed).toBe(1);
  });
});
