'use strict';

// Homey Pro can expose zw_secure only to its management API. In that case
// wait for an operator to confirm S0 for this exact node and initialization.
// Never carry approval across a device re-add or an app restart.
const Driver = require('./base-device');
const { randomBytes } = require('crypto');

module.exports = class Observer extends Driver {
  secure() {
    return !this.hasCapability('locked') && this.hasCapability('yrm_secured')
      && this.sessionVerified === true;
  }

  async onInit() {
    this.sessionVerified = false;
    await this.setUnavailable('Awaiting controller S0 verification');
    const node = await this.homey.zwave.getNode(this);
    // The CLI checks all three management API IDs before confirming this node.
    if (!Number.isInteger(node.nodeId) || node.nodeId < 1 ||
        this.hasCapability('locked') || !this.hasCapability('yrm_secured')) {
      return this.setUnavailable('Unexpected observer identity');
    }
    const settings = this.homey.settings;
    const key = 'check_' + node.nodeId;
    const challenge = randomBytes(16).toString('hex');
    this.check = async name => {
      if (name !== key || this.sessionVerified || settings.get(key) !== challenge) return;
      settings.removeListener('set', this.check);
      this.sessionVerified = true;
      try {
        await super.onInit();
      } catch {
        this.sessionVerified = false;
        await this.setUnavailable('Observer initialization failed');
      }
    };
    settings.on('set', this.check);
    settings.set('pending_' + node.nodeId, challenge);
  }

  onDeleted() {
    this.sessionVerified = false;
    if (this.check) this.homey.settings.removeListener('set', this.check);
    super.onDeleted();
  }
};
