'use strict';

/**
 * Adapter frontend: mempertahankan pola google.script.run lama,
 * tetapi setiap pemanggilan dikirim sebagai HTTP POST ke server Node.js.
 */
(function installNodeApiBridge() {
  const googleCompat = window.google || (window.google = {});
  googleCompat.script = googleCompat.script || {};

  function createRunner() {
    let successHandler = null;
    let failureHandler = null;

    const runner = {
      withSuccessHandler(callback) {
        successHandler = typeof callback === 'function' ? callback : null;
        return proxy;
      },
      withFailureHandler(callback) {
        failureHandler = typeof callback === 'function' ? callback : null;
        return proxy;
      }
    };

    const proxy = new Proxy(runner, {
      get(target, property) {
        if (property in target) return target[property];
        if (typeof property !== 'string' || property.startsWith('_')) return undefined;

        return (...args) => {
          fetch(`/api/${encodeURIComponent(property)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args })
          })
            .then(async response => {
              const payload = await response.json().catch(() => ({}));
              if (!response.ok || !payload.success) {
                throw new Error(payload.error || `HTTP ${response.status}`);
              }
              return payload.data;
            })
            .then(data => {
              if (successHandler) successHandler(data);
            })
            .catch(error => {
              const normalizedError = { message: error.message || 'Kesalahan jaringan.' };
              if (failureHandler) failureHandler(normalizedError);
              else console.error('[Node API]', error);
            });
        };
      }
    });

    return proxy;
  }

  Object.defineProperty(googleCompat.script, 'run', {
    configurable: false,
    enumerable: true,
    get: createRunner
  });
})();
