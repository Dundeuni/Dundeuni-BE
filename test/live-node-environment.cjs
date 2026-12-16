const { TestEnvironment } = require('jest-environment-node');

// Jest isolates symbol-keyed globals, but the Node Gemini SDK dispatches
// through the same Undici instance as the host's native fetch.
module.exports = class LiveNodeEnvironment extends TestEnvironment {
  async setup() {
    await super.setup();
    const key = Symbol.for('undici.globalDispatcher.1');
    void new Headers();
    if (globalThis[key]) this.global[key] = globalThis[key];
  }
};
