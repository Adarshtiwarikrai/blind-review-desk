import { act, render, screen } from '@testing-library/react';
import type { ComponentType } from 'react';
import { describe, expect, it } from 'vitest';

import { lazyPage } from './lazyPage';
import { PageHeading } from './PageHeading';

function Review() {
  return <PageHeading level={2}>Review an item</PageHeading>;
}

/** A page whose code arrives when the test says so. */
function deferredPage() {
  let arrive: () => void = () => undefined;
  const loaded = new Promise<{ default: ComponentType }>((resolve) => {
    arrive = () => resolve({ default: Review });
  });
  const Page = lazyPage(() => loaded, 'Loading the review workspace…');
  return {
    Page,
    arrive: () =>
      act(async () => {
        arrive();
        await loaded;
      }),
  };
}

describe('lazyPage', () => {
  it('shows a loading state inside the shell, then the page with focus on its heading', async () => {
    const { Page, arrive } = deferredPage();
    render(
      <main tabIndex={-1}>
        <PageHeading>Summarisation quality</PageHeading>
        <Page />
      </main>,
    );
    // What the shell does on a route change while the page is still on its way.
    screen.getByRole('heading', { level: 1 }).focus();

    expect(screen.getByRole('status')).toHaveTextContent('Loading the review workspace…');
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();

    await arrive();

    expect(await screen.findByRole('heading', { level: 2, name: 'Review an item' })).toHaveFocus();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('leaves focus alone when the user has moved on while the page was loading', async () => {
    const { Page, arrive } = deferredPage();
    render(
      <main tabIndex={-1}>
        <button type="button">Sign out</button>
        <Page />
      </main>,
    );
    screen.getByRole('button', { name: 'Sign out' }).focus();

    await arrive();

    expect(await screen.findByRole('heading', { level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toHaveFocus();
  });
});
