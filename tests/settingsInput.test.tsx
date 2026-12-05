// @vitest-environment happy-dom
//
// Clearing a Settings number to retype it used to apply 0 on the way: a max
// price of 0 excluded every town and wrote 0 into the share link.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { DEFAULT_CONFIG } from '../src/core/defaultConfig';
import { Settings } from '../src/ui/Settings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Types into a controlled input the way React listens for it. */
function type(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

it('applies nothing for an emptied field, then the retyped value', () => {
  const onSearch = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      <Settings
        config={DEFAULT_CONFIG}
        towns={[]}
        onTarget={() => {}}
        onSearch={onSearch}
        onUi={() => {}}
        onReset={() => {}}
      />,
    ),
  );
  const price = host.querySelector<HTMLInputElement>('#maxPrice')!;

  act(() => type(price, ''));
  expect(onSearch).not.toHaveBeenCalled();
  // The box stays empty while editing rather than snapping back.
  expect(price.value).toBe('');

  act(() => type(price, '900'));
  expect(onSearch).toHaveBeenLastCalledWith({ maxHomePrice: 900_000 });

  act(() => root.unmount());
  host.remove();
});
