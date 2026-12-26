import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CONSOLE_BUILD, VersionBadge } from './VersionBadge';

describe('VersionBadge', () => {
  test('the build was stamped from the repository, not left unknown', () => {
    expect(CONSOLE_BUILD.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(CONSOLE_BUILD.commit).toMatch(/^[0-9a-f]{7}$/);
  });

  test("shows the server's version, with its commit in the title", () => {
    render(<VersionBadge server={{ version: '0.1.965', commit: CONSOLE_BUILD.commit }} compare />);
    const badge = screen.getByTestId('app-version');
    expect(badge).toHaveTextContent('v0.1.965');
    expect(badge).toHaveAttribute('title', `Version 0.1.965 · commit ${CONSOLE_BUILD.commit}`);
    expect(badge).not.toHaveTextContent(/out of sync/);
  });

  test('says so when the screen and the server were built from different commits', () => {
    render(<VersionBadge server={{ version: '0.1.990', commit: 'abcdef0' }} compare />);
    const badge = screen.getByTestId('app-version');
    expect(badge).toHaveTextContent('out of sync with this screen');
    expect(badge.getAttribute('title')).toContain(`built from commit ${CONSOLE_BUILD.commit}`);
    expect(badge.getAttribute('title')).toContain('running commit abcdef0');
  });

  test('a development server is not compared, since it reloads its own code', () => {
    render(<VersionBadge server={{ version: '0.1.990', commit: 'abcdef0' }} compare={false} />);
    expect(screen.getByTestId('app-version')).not.toHaveTextContent(/out of sync/);
  });

  test('a server that cannot say its commit is not called out of sync', () => {
    render(<VersionBadge server={{ version: '0.1.0-unknown', commit: 'unknown' }} compare />);
    expect(screen.getByTestId('app-version')).not.toHaveTextContent(/out of sync/);
  });

  test("before the server answers, the screen's own version is shown", () => {
    render(<VersionBadge compare />);
    expect(screen.getByTestId('app-version')).toHaveTextContent(`v${CONSOLE_BUILD.version}`);
  });
});
