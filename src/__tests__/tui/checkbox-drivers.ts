import { mock, type Mock } from 'bun:test';
import { collectText, findClickableByContent, type FakeNode, type SyntheticMouseEvent } from './primitives.js';

export const findNestedClickableByContent = (node: FakeNode, text: string): FakeNode | undefined => {
  for (const child of node.children) {
    if (typeof child !== 'object') {
      continue;
    }
    const found = findNestedClickableByContent(child, text);
    if (found) {
      return found;
    }
  }
  return typeof node.props.onMouseUp === 'function' && collectText(node).includes(text) ? node : undefined;
};

export interface CheckboxToggle {
  readonly row: FakeNode;
  readonly checkbox: FakeNode;
  readonly stopPropagation: Mock<() => void>;
}

export const toggleCheckboxFor = (rendered: unknown, name: string): CheckboxToggle => {
  const row = findClickableByContent(rendered as FakeNode, name);
  const checkbox = row === undefined ? undefined : (findNestedClickableByContent(row, '[ ]') ?? findNestedClickableByContent(row, '[x]'));
  if (row === undefined || checkbox === undefined) {
    throw new Error(`Expected a nested clickable checkbox in hook row '${name}'`);
  }
  const stopPropagation = mock((): void => undefined);
  (checkbox.props.onMouseUp as (event?: SyntheticMouseEvent) => void)({ stopPropagation });
  return { row, checkbox, stopPropagation };
};
