import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AttachButton, AttachmentStrip } from '../../src/renderer/components/Attachments';

it('the attach button picks any file where the box takes files, images only where it does not', () => {
  const render = (imagesOnly?: boolean) => renderToStaticMarkup(createElement(AttachButton, { imagesOnly, onFiles: () => {} }));
  const any = render();
  expect(any).toContain('aria-label="Add attachment"');
  expect(any).not.toContain('accept=');
  expect(render(true)).toContain('accept="image/*"');
});

it('files show as cards with their names, each removable', () => {
  const html = renderToStaticMarkup(
    createElement(AttachmentStrip, { items: [], files: [{ path: '/home/u/.agent-workspace/uploads/report.pdf', name: 'report.pdf', uploaded: true }], busy: false, onRemove: () => {}, onRemoveFile: () => {} }),
  );
  expect(html).toContain('report.pdf');
  expect(html).toContain('aria-label="Remove report.pdf"');
});
