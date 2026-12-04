import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AttachButton } from '../../src/renderer/components/Attachments';

it('allows selecting documents in SSH chats and keeps the local image picker', () => {
  const render = (remoteHost?: string) =>
    renderToStaticMarkup(createElement(AttachButton, { remoteHost, onFiles: () => {} }));
  const sshPicker = render('test-host');
  expect(sshPicker).toContain('aria-label="Add files"');
  expect(sshPicker).toContain('Upload documents to test-host');
  expect(sshPicker).not.toContain('accept=');
  expect(render()).toContain('accept="image/*"');
});
