import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { Pagination } from './Pagination';

describe('Pagination', () => {
  it('offers the next page and reports how many entries are shown', async () => {
    const onLoadMore = vi.fn();
    render(
      <Pagination
        count={25}
        noun={['project', 'projects']}
        hasMore
        loadingMore={false}
        onLoadMore={onLoadMore}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Showing the first 25 projects');
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it('hides the button on the last page', () => {
    render(
      <Pagination
        count={1}
        noun={['project', 'projects']}
        hasMore={false}
        loadingMore={false}
        onLoadMore={() => undefined}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Showing all 1 project');
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('keeps the list usable when the next page fails and lets the user try again', async () => {
    const onLoadMore = vi.fn();
    render(
      <Pagination
        count={25}
        noun={['project', 'projects']}
        hasMore
        loadingMore={false}
        loadMoreError={new Error('boom')}
        onLoadMore={onLoadMore}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Could not load more.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onLoadMore).toHaveBeenCalledOnce();
  });
});
