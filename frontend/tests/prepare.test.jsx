import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ startPrepare: vi.fn(), getPrepareStatus: vi.fn() }));
vi.mock('../src/api/testApi', () => api);

import PrepareBanner from '../src/components/PrepareBanner';

beforeEach(() => {
  api.startPrepare.mockReset();
  api.getPrepareStatus.mockReset();
});

describe('preparing the first test in the background', () => {
  it('starts preparing on open, shows progress, and says when the test is ready', async () => {
    api.startPrepare.mockResolvedValue({ status: 'running', progress: 30 });
    api.getPrepareStatus.mockResolvedValueOnce({ status: 'running', progress: 70 }).mockResolvedValue({ status: 'succeeded', progress: 100 });

    render(<PrepareBanner jdId="jd-1" pollMs={5} />);
    expect(api.startPrepare).toHaveBeenCalledWith('jd-1');
    expect(await screen.findByText(/30% done/)).toBeTruthy();
    expect(screen.getByText(/You can start now/)).toBeTruthy();
    expect(await screen.findByText(/70% done/)).toBeTruthy();
    expect(await screen.findByText('Your skill test is ready.')).toBeTruthy();
  });

  it('says nothing when the questions were already written', async () => {
    api.startPrepare.mockResolvedValue({ status: 'ready', progress: 100 });
    const { container } = render(<PrepareBanner jdId="jd-1" pollMs={5} />);
    await waitFor(() => expect(api.startPrepare).toHaveBeenCalled());
    expect(container.textContent).toBe('');
    expect(api.getPrepareStatus).not.toHaveBeenCalled();
  });

  it('stays out of the way if preparing cannot start', async () => {
    api.startPrepare.mockRejectedValue(new Error('offline'));
    const { container } = render(<PrepareBanner jdId="jd-1" pollMs={5} />);
    await waitFor(() => expect(api.startPrepare).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
