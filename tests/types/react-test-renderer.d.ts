/**
 * Minimal local type surface for `react-test-renderer` (the package ships no
 * type declarations and the repo does not depend on @types/react-test-renderer).
 * Only the API used by the unit tests is declared.
 */
declare module "react-test-renderer" {
  import type { ElementType, ReactElement } from "react";

  export interface ReactTestRendererNode {
    props: Record<string, unknown>;
    findAll(
      predicate: (node: ReactTestRendererNode) => boolean,
    ): ReactTestRendererNode[];
    findAllByProps(props: Record<string, unknown>): ReactTestRendererNode[];
    findAllByType(type: ElementType): ReactTestRendererNode[];
  }

  export interface ReactTestRenderer {
    root: {
      findByProps(props: Record<string, unknown>): ReactTestRendererNode;
      findAll(
        predicate: (node: ReactTestRendererNode) => boolean,
      ): ReactTestRendererNode[];
      findAllByType(type: ElementType): ReactTestRendererNode[];
    };
    unmount(): void;
  }

  export function act(callback: () => void): void;
  export function create(element: ReactElement): ReactTestRenderer;
}
