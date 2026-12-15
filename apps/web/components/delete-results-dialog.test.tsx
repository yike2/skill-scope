// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { DeleteOutputs } from '../src/api.ts';
import { DeleteResultsDialog } from './delete-results-dialog.tsx';

const navigation = vi.hoisted(() => ({ router: { replace: (() => {}) as (url: string) => void } }));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
  usePathname: () => '/results',
}));

const DESCRIPTION =
  "This deletes them from the Skill Scope server only. The machine's local store keeps them, and this machine does not upload them again, unless it never received the server's answer to that upload; then it is sent again once. This cannot be undone.";
const GONE = 'These results are already gone. Reload the page.';
const FAILED = 'Something went wrong. Try again.';
const HTML = '<img src=x onerror=alert(1)>';
const IDS = ['s2', 's3'];

let replace: Mock<(url: string) => void>;
let fetchMock: Mock<typeof fetch>;
let onDeleted: Mock<() => void>;

beforeEach(() => {
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  onDeleted = vi.fn<() => void>();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function answer(status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(status === 204 ? null : { error: { code: 'x', message: 'x' } }),
  } as Response;
}

function renderDialog(
  props: Partial<{
    title: string;
    target: DeleteOutputs['target'];
    label: string;
  }> = {},
): void {
  render(
    <DeleteResultsDialog
      label={props.label ?? 'Delete day results'}
      title={props.title ?? 'Delete the results of work-laptop on 2026-12-10?'}
      sessionIds={IDS}
      target={props.target}
      onDeleted={onDeleted}
    />,
  );
}

function open(label = 'Delete day results'): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: label }));
  return screen.getByRole('alertdialog');
}

function deleteButton(): HTMLButtonElement {
  return within(screen.getByRole('alertdialog')).getByRole<HTMLButtonElement>('button', {
    name: 'Delete',
  });
}

async function settle(): Promise<void> {
  await act(async () => {});
}

describe('DeleteResultsDialog', () => {
  it('DEL-01: the trigger opens an alert dialog with the title and the server-only description', () => {
    renderDialog();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const dialog = open();
    expect(
      within(dialog).getByRole('heading', {
        name: 'Delete the results of work-laptop on 2026-12-10?',
      }),
    ).toBeDefined();
    expect(within(dialog).getByText(DESCRIPTION)).toBeDefined();
  });

  it('DEL-02: Cancel closes and sends nothing', () => {
    renderDialog();
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // Escape closes an idle dialog too.
    open();
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('DEL-03: Delete sends exactly the ids and target; while pending it is disabled and cannot close', async () => {
    let resolve: (response: Response) => void = () => {};
    fetchMock.mockReturnValue(
      new Promise<Response>((r) => {
        resolve = r;
      }),
    );
    renderDialog({ target: { kind: 'skill', name: 'example-plugin:grilling' } });
    open();
    fireEvent.click(deleteButton());
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/outputs');
    expect(init?.method).toBe('DELETE');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({
      sessionIds: IDS,
      target: { kind: 'skill', name: 'example-plugin:grilling' },
    });
    expect(deleteButton().disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).not.toBeNull();
    // Cancel is disabled while pending, or a click on it leaves the dialog open.
    const cancel = within(screen.getByRole('alertdialog')).getByRole<HTMLButtonElement>('button', {
      name: 'Cancel',
    });
    if (!cancel.disabled) fireEvent.click(cancel);
    expect(screen.queryByRole('alertdialog')).not.toBeNull();
    resolve(answer(204));
    await settle();
  });

  it('DEL-03: with no target the body holds only sessionIds', async () => {
    fetchMock.mockResolvedValue(answer(204));
    renderDialog();
    open();
    fireEvent.click(deleteButton());
    await settle();
    const init = fetchMock.mock.calls[0]?.[1];
    expect(JSON.parse(String(init?.body))).toEqual({ sessionIds: IDS });
  });

  it('DEL-04: a 204 closes the dialog and calls onDeleted once', async () => {
    fetchMock.mockResolvedValue(answer(204));
    renderDialog();
    open();
    fireEvent.click(deleteButton());
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a 404', () => Promise.resolve(answer(404)), GONE],
    ['a 500', () => Promise.resolve(answer(500)), FAILED],
    ['a network error', () => Promise.reject(new TypeError('Failed to fetch')), FAILED],
  ])('DEL-05: %s shows its message in the open dialog', async (_what, failure, message) => {
    fetchMock.mockImplementation(failure);
    renderDialog();
    open();
    fireEvent.click(deleteButton());
    await waitFor(() => {
      expect(within(screen.getByRole('alertdialog')).getByRole('alert').textContent).toBe(message);
    });
    expect(deleteButton().disabled).toBe(false);
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('DEL-06: a 401 goes to /login?next=/results', async () => {
    fetchMock.mockResolvedValue(answer(401));
    renderDialog();
    open();
    fireEvent.click(deleteButton());
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/login?next=/results');
    });
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('DEL-07: a title holding HTML stays text; the trigger is named by its label', () => {
    renderDialog({
      title: `Delete all results of ${HTML}?`,
      label: `Delete results of ${HTML} on 2026-12-10`,
    });
    expect(
      screen.getAllByRole('button', { name: `Delete results of ${HTML} on 2026-12-10` }),
    ).toHaveLength(1);
    const dialog = open(`Delete results of ${HTML} on 2026-12-10`);
    expect(
      within(dialog).getByRole('heading', { name: `Delete all results of ${HTML}?` }),
    ).toBeDefined();
    expect(document.querySelector('img')).toBeNull();
  });

  it('DEL-09: the trigger is icon-only, named and titled by its label', () => {
    renderDialog();
    const trigger = screen.getByRole('button', { name: 'Delete day results' });
    expect(trigger.getAttribute('title')).toBe('Delete day results');
    expect((trigger.textContent ?? '').trim()).toBe('');
    const icon = trigger.querySelector('svg');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
  });

  it('DEL-08: Cancel and Escape give focus back to the trigger', async () => {
    renderDialog();
    for (const close of [
      () => {
        fireEvent.click(
          within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
        );
      },
      () => {
        fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
      },
    ]) {
      const trigger = screen.getByRole('button', { name: 'Delete day results' });
      trigger.focus();
      fireEvent.click(trigger);
      expect(screen.getByRole('alertdialog')).toBeDefined();
      close();
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).toBeNull();
      });
      expect(document.activeElement).toBe(trigger);
    }
  });
});
