import 'core-js/actual/global-this';
import 'core-js/actual/array/at';
import 'core-js/actual/object/from-entries';
import 'core-js/actual/object/has-own';
import 'core-js/actual/promise/all-settled';
import 'core-js/actual/string/replace-all';
import 'core-js/actual/structured-clone';
import 'core-js/actual/queue-microtask';
import ResizeObserver from 'resize-observer-polyfill/dist/ResizeObserver.js';

if (!window.ResizeObserver) window.ResizeObserver = ResizeObserver;

if (!window.requestIdleCallback) {
  window.requestIdleCallback = (callback) => window.setTimeout(() => callback({
    didTimeout: false,
    timeRemaining: () => 0,
  }), 1);
  window.cancelIdleCallback = (id) => window.clearTimeout(id);
}
