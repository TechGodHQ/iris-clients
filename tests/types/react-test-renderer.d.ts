/**
 * Minimal local type surface for `react-test-renderer` (the package ships no
 * type declarations and the repo does not depend on @types/react-test-renderer).
 * Only the API used by the safe-area unit test is declared.
 */
declare module "react-test-renderer" {
  import type { ReactElement } from "react";

  export interface ReactTestRendererNode {
    props: Record<string, unknown>;
  }

  export interface ReactTestRenderer {
    root: {
      findByProps(props: Record<string, unknown>): ReactTestRendererNode;
    };
    unmount(): void;
  }

  export function act(callback: () => void): void;
  export function create(element: ReactElement): ReactTestRenderer;
}
