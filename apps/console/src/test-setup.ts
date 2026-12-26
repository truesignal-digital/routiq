import { configure } from "@testing-library/react";

// As in apps/web: a first render on a loaded CI runner takes longer than the 1 s default (#120).
configure({ asyncUtilTimeout: 10_000 });

if (typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      media: query,
      matches: false,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

window.scrollTo = () => {};
