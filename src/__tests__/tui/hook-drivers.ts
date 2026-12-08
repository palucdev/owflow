import { mock, type Mock } from 'bun:test';
import { collectText, findClickableByContent, type FakeNode } from './primitives.js';

export const findHookContainer = (node: FakeNode, name: string): FakeNode | undefined => {
  const children = node.children.filter((child): child is FakeNode => typeof child === 'object');
  // The per-hook container holds the name/status line and the buttons line as
  // separate direct children; ancestors see both only through nested collection,
  // so requiring them on distinct children rules out the root and other hooks.
  const hasNameRow = children.some((child) => {
    const text = collectText(child);
    return text.includes(name) && !text.includes('Show logs');
  });
  const hasButtonsRow = children.some((child) => collectText(child).includes('Show logs'));
  if (hasNameRow && hasButtonsRow) {
    return node;
  }
  for (const child of children) {
    const found = findHookContainer(child, name);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
};

export interface HookButtonQuery {
  readonly rendered: unknown;
  readonly name: string;
  readonly labels: readonly string[];
}

export const findHookButton = (query: HookButtonQuery): FakeNode | undefined => {
  const container = findHookContainer(query.rendered as FakeNode, query.name);
  if (container === undefined) {
    return undefined;
  }
  const search = (current: FakeNode): FakeNode | undefined => {
    for (const child of current.children) {
      if (typeof child !== 'object') {
        continue;
      }
      const found = search(child);
      if (found !== undefined) {
        return found;
      }
    }
    return typeof current.props.onMouseUp === 'function' && query.labels.includes(collectText(current).trim()) ? current : undefined;
  };
  return search(container);
};

export interface HookToggle {
  readonly toggle: FakeNode;
  readonly stopPropagation: Mock<() => void>;
}

export const toggleHookFor = (rendered: unknown, name: string): HookToggle => {
  const toggle = findHookButton({ rendered, name, labels: ['Disable', 'Enable'] });
  if (toggle === undefined) {
    throw new Error(`Expected a clickable Disable/Enable toggle button for hook '${name}'`);
  }
  const stopPropagation = mock((): void => undefined);
  (toggle.props.onMouseUp as (event?: SyntheticMouseEvent) => void)({ stopPropagation });
  return { toggle, stopPropagation };
};

export interface SyntheticMouseEvent {
  stopPropagation(): void;
}

export interface DetailClickOptions {
  readonly name: string;
  readonly event?: SyntheticMouseEvent;
}

export const openDetailFor = (rendered: unknown, options: DetailClickOptions): FakeNode => {
  const showLogsButton = findHookButton({ rendered, name: options.name, labels: ['Show logs'] });
  if (showLogsButton === undefined) {
    throw new Error(`Expected a clickable "Show logs" button for hook '${options.name}' in the rendered sidebar`);
  }
  (showLogsButton.props.onMouseOver as (() => void) | undefined)?.();
  (showLogsButton.props.onMouseOut as (() => void) | undefined)?.();
  (showLogsButton.props.onMouseUp as (event?: SyntheticMouseEvent) => void)(options.event);
  return showLogsButton;
};

export const openLogsFrom = (detail: FakeNode, event?: SyntheticMouseEvent): FakeNode => {
  const viewLogsButton = findClickableByContent(detail, 'View logs');
  if (viewLogsButton === undefined) {
    throw new Error('Expected clickable "View logs" button in the detail popup');
  }
  (viewLogsButton.props.onMouseOver as (() => void) | undefined)?.();
  (viewLogsButton.props.onMouseOut as (() => void) | undefined)?.();
  (viewLogsButton.props.onMouseUp as (event?: SyntheticMouseEvent) => void)(event);
  return viewLogsButton;
};
