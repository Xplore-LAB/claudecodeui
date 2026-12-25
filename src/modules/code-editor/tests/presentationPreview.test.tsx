import { fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { expect, test, vi } from 'vitest';

import CodeEditorPresentationPreview from '@/modules/code-editor/CodeEditorPresentationPreview';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; number?: number }) =>
      options?.defaultValue?.replace('{{number}}', String(options.number)) ?? key,
  }),
}));
vi.mock('@/modules/paper-library', () => ({ pdfWorkerUrl: '/worker' }));
vi.mock('@/shared/api', () => ({
  api: {
    readPresentationPreview: async () => new Response('%PDF-', { headers: { 'Content-Type': 'application/pdf' } }),
  },
}));
vi.mock('react-pdf', () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: ({ children, onLoadSuccess }: { children: ReactNode; onLoadSuccess: (doc: unknown) => void }) => {
    useEffect(() => {
      onLoadSuccess({
        numPages: 6,
        getPage: async () => ({ getViewport: () => ({ width: 960, height: 540 }) }),
      });
    }, []);
    return <div>{children}</div>;
  },
  Page: ({ pageNumber }: { pageNumber: number }) => <span>{pageNumber}</span>,
}));

test('thumbnail navigation and presentation preserve the slide position', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const measuring = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(450);
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  try {
    render(<CodeEditorPresentationPreview projectId="test" filePath="slides.pptx" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Slide 4' }));
    expect(screen.getByText('4 / 6')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'presentation.play' }));
    expect(screen.queryByRole('navigation')).toBeNull();
    const stage = document.activeElement!;
    fireEvent.keyDown(stage, { key: 'ArrowRight' });
    expect(screen.getByText('5 / 6')).toBeTruthy();
    fireEvent.keyDown(stage, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Slide 5' }).getAttribute('aria-current')).toBe('page');
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    measuring.mockRestore();
    height.mockRestore();
    vi.unstubAllGlobals();
  }
});
