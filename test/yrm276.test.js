'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const vm = require('node:vm');
const fs = require('node:fs');
const mod = {};
vm.runInNewContext(fs.readFileSync(require.resolve('../drivers/YRM276/device'), 'utf8'),
  {module: mod, require: name => { assert.equal(name, 'homey'); return {Device: class {}}; }});

function fixture(secure = 'S0', observer = true) {
  const lock = new EventEmitter();
  const battery = new EventEmitter();
  const state = {secure, values: {}, writes: [], reads: 0, mode: 'Door Secured'};
  lock.DOOR_LOCK_OPERATION_GET = async () => {
    state.reads++;
    return {'Door Lock Mode': state.mode};
  };
  lock.DOOR_LOCK_OPERATION_SET = async data => state.writes.push(data['Door Lock Mode']);
  battery.BATTERY_GET = async () => ({'Battery Level (Raw)': [84]});
  const device = Object.assign(new mod.exports(), {
    getSetting: key => key === 'zw_secure' ? state.secure : undefined,
    getAvailable: () => state.available,
    setUnavailable: async () => { state.available = false; },
    setAvailable: async () => { state.available = true; },
    setCapabilityValue: async (k, v) => { state.values[k] = v; },
    hasCapability: k => observer && k === 'yrm_secured',
    registerCapabilityListener: (k, cb) => { state.command = cb; },
    homey: {zwave: {getNode: async () => ({CommandClass: {
      COMMAND_CLASS_DOOR_LOCK: lock, COMMAND_CLASS_BATTERY: battery,
    }})}},
  });
  return {device, state, lock, battery};
}

test('exact secure fingerprint and no inherited parameter writes', () => {
  const d = require('../drivers/YRM276/driver.compose.json');
  const app = require('../app.json');
  assert.deepEqual(app.drivers.find(x => x.id === 'YRM276'), {id: 'YRM276', ...d});
  const z = d.zwave;
  assert.deepEqual([z.manufacturerId, z.productTypeId, z.productId], [[297],[32788],[5632]]);
  assert.equal(z.requireSecure, true);
  assert.equal(d.settings, undefined);
});

test('no connection or commands for insecure or unknown status', async () => {
  for (const status of ['No', 'Yes', 'Security S0 failed', '', null, 'unknown', 'false']) {
    const {device, state} = fixture(status, false);
    await device.onInit();
    assert.equal(state.available, false);
    assert.equal(state.reads, 0);
    assert.equal(state.command, undefined);
  }
});

test('observer reports battery and lock without registering commands', async () => {
  const {device, state, lock, battery} = fixture();
  await device.onInit();
  assert.equal(state.command, undefined);
  assert.equal(state.values.yrm_secured, true);
  assert.equal(state.values.measure_battery, 84);
  lock.emit('report', {name:'DOOR_LOCK_OPERATION_REPORT'}, {'Door Lock Mode':'Door Unsecured'});
  battery.emit('report', {name:'BATTERY_REPORT'}, {'Battery Level (Raw)':[255]});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.values.yrm_secured, false);
  assert.equal(state.values.measure_battery, null);
  assert.equal(state.values.alarm_battery, true);
  assert.deepEqual(state.writes, []);
  device.onDeleted();
  assert.equal(lock.listenerCount('report'), 0);
});

test('unknown mode never turns into an unlock', async () => {
  const {device, state} = fixture('Security S0', false);
  state.mode = 'Unknown';
  await device.onInit();
  assert.equal(state.available, false);
  assert.equal(state.values.locked, undefined);
  await assert.rejects(state.command(false));
  assert.deepEqual(state.writes, []);
});

test('command requires matching readback and never retries', async () => {
  const {device, state} = fixture('S0', false);
  await device.onInit();
  await assert.rejects(state.command(false), /unconfirmed/);
  assert.equal(state.available, false);
  assert.deepEqual(state.writes, ['Door Unsecured']);
});

test('successful readback and loss of secure status', async () => {
  const {device, state} = fixture('Security S0', false);
  await device.onInit();
  state.mode = 'Door Unsecured';
  await state.command(false);
  assert.equal(state.values.locked, false);
  state.secure = 'No';
  await assert.rejects(state.command(true));
  assert.deepEqual(state.writes, ['Door Unsecured']);
});

test('Homey Security S0 label enables read-only status without lock commands', async () => {
  const {device, state} = fixture('Security S0');
  await device.onInit();
  assert.equal(state.available, true);
  assert.equal(state.values.yrm_secured, true);
  assert.equal(state.command, undefined);
  assert.deepEqual(state.writes, []);
});

test('observer accepts only its current node session and never writable capabilities', async () => {
  const session = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../tools/observer-session'), 'utf8'),
    {module: session, require: name => name === 'crypto' ? require('node:crypto') : mod.exports});
  const settings = new EventEmitter();
  const values = new Map();
  settings.get = k => values.get(k);
  settings.set = (k, v) => { values.set(k, v); settings.emit('set', k); };
  const start = async observer => {
    const {device, state} = fixture(null, observer);
    const reader = Object.assign(new session.exports(), device);
    reader.homey.settings = settings;
    const getNode = reader.homey.zwave.getNode;
    reader.homey.zwave.getNode = async () => ({...await getNode(), nodeId: 8});
    await reader.onInit();
    return {reader, state};
  };
  const first = await start(true);
  const previous = settings.get('pending_8');
  first.reader.onDeleted();
  const {reader, state} = await start(true);
  settings.set('check_8', previous);
  settings.set('check_9', settings.get('pending_8'));
  assert.equal(state.reads, 0);
  settings.set('check_8', settings.get('pending_8'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.reads, 1);
  assert.equal(state.available, true);
  assert.equal(state.command, undefined);
  reader.onDeleted();
  assert.equal(reader.secure(), false);
  const writable = await start(false);
  settings.set('check_8', settings.get('pending_8'));
  assert.equal(writable.state.reads, 0);
  assert.equal(writable.state.available, false);
});

test('manual events coalesce into a status read and cannot supply a lock state', async () => {
  for (const name of ['NOTIFICATION', 'ALARM']) {
    const {device, state} = fixture();
    const events = new EventEmitter();
    const node = await device.homey.zwave.getNode();
    node.CommandClass['COMMAND_CLASS_' + name] = events;
    device.homey.zwave.getNode = async () => node;
    let run;
    device.homey.setTimeout = fn => { assert.equal(run, undefined); run = fn; return 1; };
    device.homey.clearTimeout = () => { run = undefined; };
    state.mode = 'Door Unsecured';
    await device.onInit();
    const emit = () => events.emit('report', {name: name + '_REPORT'}, {});
    emit();
    emit();
    assert.equal(state.values.yrm_secured, false);
    state.mode = 'Door Secured';
    await run();
    run = undefined;
    assert.equal(state.values.yrm_secured, true);
    assert.equal(state.reads, 2);
    assert.deepEqual(state.writes, []);
    emit();
    device.onDeleted();
    assert.equal(run, undefined);
    assert.equal(events.listenerCount('report'), 0);
  }
});
