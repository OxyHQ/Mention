import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { replySettingsMenuRows } from '../ReplySettingsMenuItems';

jest.mock('@oxy.so/bloom/dropdown-menu', () => ({
  DropdownMenuCheckboxItem: 'DropdownMenuCheckboxItem',
  DropdownMenuLabel: 'DropdownMenuLabel',
  DropdownMenuRadioGroup: 'DropdownMenuRadioGroup',
  DropdownMenuRadioItem: 'DropdownMenuRadioItem',
  DropdownMenuSeparator: 'DropdownMenuSeparator',
}));

const t = ((key: string) => key) as unknown as TFunction;

/** The rows as Bloom reads them: elements written in place, through the fragment. */
function rows(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  const fragment = node as ReactElement<{ children: ReactNode }>;
  return Children.toArray(fragment.props.children).filter(isValidElement) as ReactElement<
    Record<string, unknown>
  >[];
}

it('writes the rows in place, so Bloom can present them as the native menu', () => {
  const onReplyPermissionChange = jest.fn();
  const onQuotesDisabledChange = jest.fn();
  const out = rows(
    replySettingsMenuRows(
      {
        replyPermission: ['followers'],
        onReplyPermissionChange,
        quotesDisabled: false,
        onQuotesDisabledChange,
      },
      t,
    ),
  );
  expect(out.map((row) => row.type)).toEqual([
    'DropdownMenuLabel',
    'DropdownMenuRadioGroup',
    'DropdownMenuSeparator',
    'DropdownMenuCheckboxItem',
    'DropdownMenuCheckboxItem',
    'DropdownMenuCheckboxItem',
    'DropdownMenuSeparator',
    'DropdownMenuCheckboxItem',
  ]);
  const props = (index: number) => out[index]?.props ?? {};
  expect(props(3).checked).toBe(true);

  (props(4).onCheckedChange as () => void)();
  expect(onReplyPermissionChange).toHaveBeenCalledWith(['followers', 'following']);
  (props(7).onCheckedChange as (allowed: boolean) => void)(false);
  expect(onQuotesDisabledChange).toHaveBeenCalledWith(true);
});
