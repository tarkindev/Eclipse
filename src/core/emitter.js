'use strict';

// A small event emitter, so the shared code needs nothing from Node.
// Listeners run at once, in the order they were added.

class EventEmitter {
  on(name, fn) {
    if (!this.listeners_) this.listeners_ = new Map();
    if (!this.listeners_.has(name)) this.listeners_.set(name, []);
    this.listeners_.get(name).push(fn);
    return this;
  }

  off(name, fn) {
    const list = this.listeners_ && this.listeners_.get(name);
    if (!list) return this;
    const i = list.lastIndexOf(fn);
    if (i !== -1) list.splice(i, 1);
    return this;
  }

  once(name, fn) {
    const wrapped = (...args) => { this.off(name, wrapped); fn.apply(this, args); };
    return this.on(name, wrapped);
  }

  emit(name, ...args) {
    const list = this.listeners_ && this.listeners_.get(name);
    if (!list || !list.length) return false;
    for (const fn of [...list]) fn.apply(this, args);
    return true;
  }
}

module.exports = { EventEmitter };
