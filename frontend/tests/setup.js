import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import axe from 'axe-core';

afterEach(cleanup);

// jsdom has no layout, so these are not implemented; the components under test do not depend on them.
if (!window.matchMedia) window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
// Scroll-in reveals (whileInView) need an IntersectionObserver: report every element as visible at once.
if (!window.IntersectionObserver) {
  window.IntersectionObserver = class {
    constructor(cb) {
      this.cb = cb;
    }
    observe(target) {
      queueMicrotask(() => this.cb([{ target, isIntersecting: true, intersectionRatio: 1, boundingClientRect: {}, intersectionRect: {}, rootBounds: null, time: 0 }], this));
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  };
  globalThis.IntersectionObserver = window.IntersectionObserver;
}
if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.ResizeObserver = window.ResizeObserver;
}
// No canvas in jsdom: effects that draw (particles, the dot field) see no context and render nothing.
window.HTMLCanvasElement.prototype.getContext = () => null;
if (!window.SVGElement.prototype.createSVGPoint) {
  window.SVGElement.prototype.createSVGPoint = () => ({ x: 0, y: 0, matrixTransform: () => ({ x: 0, y: 0 }) });
}

/**
 * Run axe on the rendered container and return the violations. Colour contrast needs real layout and
 * rendering, which jsdom cannot do, so that rule is switched off here and still needs a browser check.
 */
export async function accessibilityViolations(container) {
  const { violations } = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  return violations.map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes[0]?.html?.slice(0, 120)}`);
}
