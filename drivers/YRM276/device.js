'use strict';

const Homey = require('homey');

class YRM276 extends Homey.Device {
  secure() {
    // Homey reports the inclusion status as a device setting. Never trust truthy "No".
    return ['security s0', 's0', 'security 0'].includes(String(this.getSetting('zw_secure')).trim().toLowerCase());
  }

  async onInit() {
    await this.setUnavailable('Waiting for a secure lock report');
    if (!this.secure()) return this.setUnavailable('Secure inclusion required');
    const { CommandClass: classes } = await this.homey.zwave.getNode(this);
    const lock = classes.COMMAND_CLASS_DOOR_LOCK;
    const battery = classes.COMMAND_CLASS_BATTERY;
    if (!lock) return this.setUnavailable('Door Lock command class missing');

    this.statusCapability = this.hasCapability('yrm_secured') ? 'yrm_secured' : 'locked';
    this.listeners = [];
    const watch = (cc, name, handler) => {
      const listener = (command, report) => {
        if (command.name === name && this.secure()) {
          handler.call(this, report).catch(() => this.error('Report update failed'));
        }
      };
      cc.on('report', listener);
      this.listeners.push(() => cc.removeListener('report', listener));
    };
    watch(lock, 'DOOR_LOCK_OPERATION_REPORT', this.updateLock);
    if (battery) watch(battery, 'BATTERY_REPORT', this.updateBattery);

    const refresh = async () => {
      if (!this.secure()) throw new Error('Secure inclusion required');
      const report = await lock.DOOR_LOCK_OPERATION_GET();
      return this.updateLock(report);
    };

    // Yale can announce a manual change through Notification V4 (0x71).
    // Use the event only to request current state. Never infer a position
    // from a keypad event or store the notification's user data.
    let timer;
    const scheduleRead = () => {
      if (timer !== undefined || !this.secure()) return;
      timer = this.homey.setTimeout(async () => {
        timer = undefined;
        if (!this.secure()) return;
        try {
          await refresh();
        } catch {
          await this.setUnavailable('No confirmed lock report after notification');
        }
      }, 750);
    };
    for (const cc of new Set([classes.COMMAND_CLASS_NOTIFICATION, classes.COMMAND_CLASS_ALARM])) {
      if (!cc) continue;
      const changed = command => {
        if (['NOTIFICATION_REPORT', 'ALARM_REPORT'].includes(command.name)) scheduleRead();
      };
      cc.on('report', changed);
      this.listeners.push(() => cc.removeListener('report', changed));
    }
    this.listeners.push(() => {
      if (timer !== undefined) this.homey.clearTimeout(timer);
    });

    // The observation build has no writable capability or command listener.
    if (this.statusCapability === 'locked') {
      this.registerCapabilityListener('locked', async value => {
        if (typeof value !== 'boolean' || !this.secure() || !this.getAvailable()) {
          throw new Error('Secure lock status required');
        }
        try {
          await lock.DOOR_LOCK_OPERATION_SET({
            'Door Lock Mode': value ? 'Door Secured' : 'Door Unsecured',
          });
          if (await refresh() !== value) throw new Error('State mismatch');
        } catch {
          await this.setUnavailable('Awaiting confirmed lock state');
          throw new Error('Lock operation unconfirmed');
        }
      });
    }
    try {
      await refresh();
    } catch {
      await this.setUnavailable('No confirmed lock report');
    }
    if (battery && this.secure()) {
      try {
        await this.updateBattery(await battery.BATTERY_GET());
      } catch {
        this.error('Battery reading unavailable');
      }
    }
  }

  async updateLock(report) {
    if (!this.secure()) return this.setUnavailable('Secure inclusion required');
    const mode = report?.['Door Lock Mode'];
    if (mode !== 'Door Secured' && mode !== 'Door Unsecured') {
      await this.setUnavailable('Unknown door lock mode');
      return null;
    }
    const secured = mode === 'Door Secured';
    await this.setCapabilityValue(this.statusCapability, secured);
    await this.setAvailable();
    return secured;
  }

  async updateBattery(report) {
    const level = report?.['Battery Level (Raw)']?.[0] ?? report?.['Battery Level'];
    if (level === 255 || level === 'battery low warning') {
      await this.setCapabilityValue('measure_battery', null);
      await this.setCapabilityValue('alarm_battery', true);
    } else if (Number.isInteger(level) && level >= 0 && level <= 100) {
      await this.setCapabilityValue('measure_battery', level);
      await this.setCapabilityValue('alarm_battery', level === 0);
    }
  }

  onDeleted() {
    for (const remove of this.listeners || []) remove();
  }
}

module.exports = YRM276;
