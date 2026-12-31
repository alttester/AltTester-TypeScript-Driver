import { describe, expect, it, vi } from 'vitest';
import { FakeAltServer, flush, type ReceivedCommand } from '../../test/fakeAltServer';
import {
  AltError,
  AltTesterInvalidServerResponse,
  CameraNotFoundException,
  CommandResponseTimeoutException,
  ComponentNotFoundException,
  InvalidCommandException,
  MultipleDriversException,
  NativeNotEnabledException,
  NativeSessionException,
  NoAppConnectedException,
  NotAvailableForNativeException,
  NotFoundException,
  WaitTimeOutException,
} from '../errors';
import { By, type AltObject as AltObjectData } from '../types';
import { AltDriver, type AltDriverOptions } from './AltDriver';
import { AltObject } from './AltObject';
import { NotificationType, PlayerPrefKeyType } from './enums';

const cube: AltObjectData = {
  name: 'Cube',
  id: 42,
  x: 1,
  y: 2,
  z: 3,
  mobileY: 4,
  type: 'GameObject',
  enabled: true,
  worldX: 5,
  worldY: 6,
  worldZ: 7,
  idCamera: 8,
  transformParentId: 9,
  transformId: 10,
};

async function setup(opts: Partial<AltDriverOptions> & { serverVersion?: string } = {}) {
  const server = new FakeAltServer({ serverVersion: opts.serverVersion });
  const driver = await AltDriver.connect({ WebSocketImpl: server.WebSocket, connectTimeout: 1, ...opts });
  return { server, driver };
}

function sent(server: FakeAltServer, name: string): ReceivedCommand[] {
  return server.commandsNamed(name);
}

const strip = ({ messageId: _m, commandName: _c, isNotification: _n, ...rest }: ReceivedCommand) => rest;

describe('binding AltDriver: connect', () => {
  it('connects with binding defaults: driverType typescript_<version>, no startup notifications', async () => {
    const { server, driver } = await setup({ appName: 'Game' });
    const url = new URL(server.last().url);
    expect(url.searchParams.get('appName')).toBe('Game');
    expect(url.searchParams.get('driverType')).toMatch(/^typescript_\d+\.\d+\.\d+$/);
    expect(sent(server, 'activateNotification')).toHaveLength(0);
    expect(driver.engine).toBe('unity');
  });

  it('infers Unreal from a 1.x SDK version and refuses Unity-only commands without sending them', async () => {
    const { server, driver } = await setup({ serverVersion: '1.2.1' });
    expect(driver.engine).toBe('unreal');
    await expect(driver.unloadScene('Menu')).rejects.toBeInstanceOf(InvalidCommandException);
    await expect(driver.resetInput()).rejects.toBeInstanceOf(InvalidCommandException);
    expect(sent(server, 'unloadScene')).toHaveLength(0);
  });

  it('lets the caller override the engine', async () => {
    const { driver } = await setup({ serverVersion: '1.2.1', engine: 'unity' });
    expect(driver.engine).toBe('unity');
  });

  it('retries while no app is connected, then throws the typed close error', async () => {
    const server = new FakeAltServer({ refuseWith: { code: 4001, reason: 'no app' } });
    const started = Date.now();
    await expect(AltDriver.connect({ WebSocketImpl: server.WebSocket, connectTimeout: 1.2 })).rejects.toBeInstanceOf(NoAppConnectedException);
    expect(server.sockets.length).toBeGreaterThan(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
  });

  it('fails fast on close codes that retrying cannot fix', async () => {
    const server = new FakeAltServer({ refuseWith: { code: 4005, reason: 'busy' } });
    await expect(AltDriver.connect({ WebSocketImpl: server.WebSocket, connectTimeout: 5 })).rejects.toBeInstanceOf(MultipleDriversException);
    expect(server.sockets).toHaveLength(1);
  });

  it('reconnects after the app disconnects (4002) and re-activates notification listeners', async () => {
    const { server, driver } = await setup();
    await driver.addNotificationListener(NotificationType.LOADSCENE, () => undefined);
    const first = server.last();
    first.serverClose(4002, 'app gone');
    await flush(10);
    server.on('getCurrentScene', () => [{ data: { name: 'Menu' } }]);
    expect(await driver.getCurrentScene()).toBe('Menu');
    expect(server.last()).not.toBe(first);
    expect(server.last().commands.map((c) => c.commandName)).toContain('activateNotification');
  });

  it('reconnects again when the app disconnects while the listeners are re-activated', async () => {
    const { server, driver } = await setup();
    await driver.addNotificationListener(NotificationType.LOADSCENE, () => undefined);
    let drops = 1;
    server.on('activateNotification', (_cmd, socket) => {
      if (drops-- <= 0) return [{ data: 'Ok' }];
      setTimeout(() => socket.serverClose(4002, 'app gone again'), 0);
      return 'silent';
    });
    server.on('getCurrentScene', () => [{ data: { name: 'Menu' } }]);
    server.last().serverClose(4002, 'app gone');
    expect(await driver.getCurrentScene()).toBe('Menu');
    expect(server.sockets).toHaveLength(3);
    expect(server.last().commands.map((c) => c.commandName)).toContain('activateNotification');
    await driver.stop();
  });

  describe('stop() during a reconnect (#9)', () => {
    const openSockets = (server: FakeAltServer) => server.sockets.filter((s) => s.readyState === 1);

    // Each case counts the sockets as soon as stop() resolves, then again later.
    const expectAllClosed = async (server: FakeAltServer) => {
      expect(openSockets(server)).toHaveLength(0);
      await flush(50);
      expect(server.sockets).toHaveLength(2); // the reconnect had already started
      expect(openSockets(server)).toHaveLength(0);
    };

    it.each([4002, 1006])('leaves no connection open when the new one is still opening (%i)', async (code) => {
      const { server, driver } = await setup();
      server.last().serverClose(code);
      await driver.stop();
      await expectAllClosed(server);
    });

    it('closes the new connection at once when the server has not registered it yet', async () => {
      const { server, driver } = await setup();
      server.options.register = false;
      server.last().serverClose(4002);
      await flush(20);
      expect(openSockets(server)).toHaveLength(1);
      await driver.stop();
      await expectAllClosed(server);
    });

    it('closes the new connection at once when the app does not answer getServerVersion, and rejects waiting commands', async () => {
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const { server, driver } = await setup({ enableLogging: logger });
      server.on('getServerVersion', () => 'silent');
      server.last().serverClose(4002);
      await flush(20);
      expect(openSockets(server)).toHaveLength(1);
      logger.info.mockClear();

      const rejected = expect(driver.getCurrentScene()).rejects.toThrow('The driver was stopped.');
      await driver.stop();
      await expectAllClosed(server);
      await rejected;
      expect(logger.info).not.toHaveBeenCalled(); // no "Connected" after the stop
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('closes the new connection while the notification listeners are re-activated', async () => {
      const { server, driver } = await setup();
      await driver.addNotificationListener(NotificationType.LOADSCENE, () => undefined);
      server.on('activateNotification', () => 'silent');
      server.last().serverClose(4002);
      await flush(20);
      expect(openSockets(server)).toHaveLength(1);
      await driver.stop();
      await expectAllClosed(server);
    });

    it('ends the retries, also when the app comes back later', async () => {
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const { server, driver } = await setup({ connectTimeout: 10, enableLogging: logger });
      server.options.refuseWith = { code: 4001, reason: 'no app' };
      server.last().serverClose(4002);
      await flush(50);
      const attempts = server.sockets.length;
      expect(attempts).toBeGreaterThan(1);

      const stopping = Date.now();
      await driver.stop();
      expect(Date.now() - stopping).toBeLessThan(500); // it does not sit out the pause between two attempts
      server.options.refuseWith = undefined;
      await flush(1500); // longer than the pause between two attempts
      expect(server.sockets).toHaveLength(attempts);
      expect(openSockets(server)).toHaveLength(0);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('rejects a command that was waiting for the reconnect, without sending it', async () => {
      const { server, driver } = await setup();
      server.last().serverClose(4002);
      const command = driver.getCurrentScene();
      const rejected = expect(command).rejects.toThrow('The driver was stopped.');
      await driver.stop();
      await rejected;
      expect(sent(server, 'getCurrentScene')).toHaveLength(0);
    });
  });
});

describe('binding AltDriver: find and wait', () => {
  it('builds paths and camera paths like the other bindings', async () => {
    const { server, driver } = await setup();
    server.on('findObject', () => [{ data: cube }]);
    server.on('findObjects', () => [{ data: [cube, cube] }]);
    const found = await driver.findObject(By.NAME, 'Cube');
    expect(found).toBeInstanceOf(AltObject);
    expect(found.toJSON()).toEqual(cube);
    await driver.findObjects(By.TAG, 'Enemy', By.NAME, 'Main Camera', false);
    await driver.findObjectWhichContains(By.TEXT, 'Play');
    await driver.findObjectsWhichContain(By.COMPONENT, 'Button');
    expect(sent(server, 'findObject').map(strip)).toEqual([
      { path: '//Cube', cameraBy: By.NAME, cameraPath: '//', enabled: true },
      { path: '//*[contains(@text,Play)]', cameraBy: By.NAME, cameraPath: '//', enabled: true },
    ]);
    expect(sent(server, 'findObjects').map(strip)).toEqual([
      { path: '//*[@tag=Enemy]', cameraBy: By.NAME, cameraPath: '//Main Camera', enabled: false },
      { path: '//*[contains(@component,Button)]', cameraBy: By.NAME, cameraPath: '//', enabled: true },
    ]);
  });

  it('maps wire error types to typed exceptions', async () => {
    const { server, driver } = await setup();
    server.on('findObject', () => [{ error: { type: 'notFound', message: 'Object //Nope not found' } }]);
    const err = await driver.findObject(By.NAME, 'Nope').catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect(err.type).toBe('notFound');
  });

  it('waitForObject polls until the object appears', async () => {
    const { server, driver } = await setup();
    let calls = 0;
    server.on('findObject', () => (++calls < 3 ? [{ error: { type: 'notFound', message: 'no' } }] : [{ data: cube }]));
    const o = await driver.waitForObject(By.NAME, 'Cube', By.NAME, '', 2, 0.01);
    expect(o.id).toBe(42);
    expect(calls).toBe(3);
  });

  it('waitForObject throws WaitTimeOutException; other errors propagate at once', async () => {
    const { server, driver } = await setup();
    server.on('findObject', () => [{ error: { type: 'notFound', message: 'no' } }]);
    await expect(driver.waitForObject(By.NAME, 'Cube', By.NAME, '', 0.05, 0.01)).rejects.toBeInstanceOf(WaitTimeOutException);
    server.on('findObject', () => [{ error: { type: 'invalidPath', message: 'bad' } }]);
    await expect(driver.waitForObject(By.PATH, '//[', By.NAME, '', 5, 0.01)).rejects.toThrow('bad');
  });

  it('the waits stop at once when the camera is missing, as in C#', async () => {
    const { server, driver } = await setup();
    let calls = 0;
    server.on('findObject', () => (++calls, [{ error: { type: 'cameraNotFound', message: 'no camera' } }]));
    await expect(driver.waitForObject(By.NAME, 'Cube', By.TAG, 'Missing', 5, 0.01)).rejects.toBeInstanceOf(CameraNotFoundException);
    await expect(driver.waitForObjectWhichContains(By.NAME, 'Cu', By.TAG, 'Missing', 5, 0.01)).rejects.toBeInstanceOf(CameraNotFoundException);
    await expect(driver.waitForObjectToNotBePresent(By.NAME, 'Cube', By.TAG, 'Missing', 5, 0.01)).rejects.toBeInstanceOf(CameraNotFoundException);
    expect(calls).toBe(3);
  });

  it('the implicit timeout replaces the default wait timeout', async () => {
    const { server, driver } = await setup();
    server.on('findObject', () => [{ error: { type: 'notFound', message: 'no' } }]);
    driver.setImplicitTimeout(0.05);
    const started = Date.now();
    await expect(driver.waitForObject(By.NAME, 'Cube', By.NAME, '', undefined, 0.01)).rejects.toThrow('after 0.05 seconds');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('waitForObjectToNotBePresent resolves on NotFound', async () => {
    const { server, driver } = await setup();
    let calls = 0;
    server.on('findObject', () => (++calls < 2 ? [{ data: cube }] : [{ error: { type: 'notFound', message: 'gone' } }]));
    await driver.waitForObjectToNotBePresent(By.NAME, 'Cube', By.NAME, '', 2, 0.01);
    expect(calls).toBe(2);
  });

  it('waitForCurrentSceneToBe polls getCurrentScene', async () => {
    const { server, driver } = await setup();
    let calls = 0;
    server.on('getCurrentScene', () => [{ data: { name: ++calls < 2 ? 'Menu' : 'Game' } }]);
    expect(await driver.waitForCurrentSceneToBe('Game', 2, 0.01)).toBe('Game');
  });

  it('normalizes Unreal "iD" rows from getAllLoadedScenesAndObjects', async () => {
    const { server, driver } = await setup();
    server.on('getAllLoadedScenesAndObjects', () => [{ data: [{ name: 'World', iD: 0, transformId: 0 }, { name: 'Btn', iD: 5, transformId: 5 }] }]);
    const rows = await driver.getAllLoadedScenesAndObjects();
    expect(rows.map((r) => [r.name, r.id, r.type])).toEqual([
      ['World', 0, ''],
      ['Btn', 5, ''],
    ]);
  });
});

describe('binding AltDriver: withText', () => {
  it('sends withText only when asked, on findObjects, findObjectsWhichContain, getAllElements and the hierarchy', async () => {
    const { server, driver } = await setup();
    server.on('findObjects', () => [{ data: [{ ...cube, text: 'Play' }] }]);
    server.on('getAllLoadedScenesAndObjects', () => [{ data: [] }]);
    await driver.findObjects(By.NAME, 'Cube');
    await driver.findObjects(By.NAME, 'Cube', By.NAME, '', true, { withText: true });
    await driver.findObjectsWhichContain(By.NAME, 'Cu', By.NAME, '', true, { withText: true });
    await driver.getAllElements(By.NAME, '', false, { withText: true });
    await driver.getAllLoadedScenesAndObjects();
    await driver.getAllLoadedScenesAndObjects(true, { withText: true });
    expect(sent(server, 'findObjects').map((c) => c.withText)).toEqual([undefined, true, true, true]);
    expect(sent(server, 'findObjects')[0]).not.toHaveProperty('withText');
    expect(sent(server, 'findObjects')[3]).toMatchObject({ path: '//*', enabled: false, withText: true });
    expect(sent(server, 'getAllLoadedScenesAndObjects').map((c) => c.withText)).toEqual([undefined, true]);
  });

  it('AltObject keeps text (null included) but toJSON stays the 14 wire fields', async () => {
    const { server, driver } = await setup();
    server.on('findObjects', () => [{ data: [{ ...cube, text: 'Play' }, { ...cube, id: 43, text: null }, cube] }]);
    const [withText, nullText, oldSdk] = await driver.findObjects(By.PATH, '//*', By.NAME, '', true, { withText: true });
    expect(withText.text).toBe('Play');
    expect(nullText.text).toBeNull();
    expect(oldSdk.text).toBeUndefined();
    expect('text' in oldSdk).toBe(false);
    expect(withText.toJSON()).toEqual(cube);
  });

  it('normalizes Unreal hierarchy rows with text', async () => {
    const { server, driver } = await setup({ serverVersion: '1.4.0' });
    server.on('getAllLoadedScenesAndObjects', () => [{ data: [{ name: 'World', iD: 0, transformId: 0, text: null }, { name: 'Btn', iD: 5, transformId: 5, text: 'OK' }] }]);
    const rows = await driver.getAllLoadedScenesAndObjects(true, { withText: true });
    expect(rows.map((r) => [r.name, r.id, r.type, r.text])).toEqual([
      ['World', 0, '', null],
      ['Btn', 5, '', 'OK'],
    ]);
  });
});

describe('binding AltObject', () => {
  async function withCube() {
    const ctx = await setup();
    ctx.server.on('findObject', () => [{ data: cube }]);
    return { ...ctx, obj: await ctx.driver.findObject(By.NAME, 'Cube') };
  }

  it('gets, sets and calls component members with the bindings’ wire shapes', async () => {
    const { server, obj } = await withCube();
    server.on('getObjectComponentProperty', () => [{ data: { x: 1 } }]);
    server.on('setObjectComponentProperty', () => [{ data: 'valueSet' }]);
    server.on('callComponentMethodForObject', () => [{ data: 3 }]);
    expect(await obj.getComponentProperty('UnityEngine.Transform', 'position', 'UnityEngine.CoreModule')).toEqual({ x: 1 });
    expect(await obj.setComponentProperty('Comp', 'speed', 'Asm', 2.5)).toBe('valueSet');
    expect(await obj.callComponentMethod('Comp', 'Add', 'Asm', [1, 'a'], ['System.Int32', 'System.String'])).toBe(3);
    expect(strip(sent(server, 'getObjectComponentProperty')[0])).toEqual({
      altObject: cube,
      component: 'UnityEngine.Transform',
      property: 'position',
      assembly: 'UnityEngine.CoreModule',
      maxDepth: 2,
    });
    expect(strip(sent(server, 'setObjectComponentProperty')[0])).toMatchObject({ value: '2.5', assembly: 'Asm' });
    expect(strip(sent(server, 'callComponentMethodForObject')[0])).toEqual({
      altObject: cube,
      component: 'Comp',
      method: 'Add',
      parameters: ['1', '"a"'],
      typeofparameters: ['System.Int32', 'System.String'],
      assembly: 'Asm',
    });
  });

  it('typed errors from component calls', async () => {
    const { server, obj } = await withCube();
    server.on('getObjectComponentProperty', () => [{ error: { type: 'componentNotFound', message: 'no comp' } }]);
    await expect(obj.getComponentProperty('X', 'y', 'Z')).rejects.toBeInstanceOf(ComponentNotFoundException);
  });

  it('tap/click wait for "Finished" and return the object from the first frame', async () => {
    const { server, obj } = await withCube();
    server.on('tapElement', () => [{ data: { ...cube, x: 99 } }, { data: 'Finished' }]);
    const tapped = await obj.tap();
    expect(tapped.x).toBe(99);
    server.on('clickElement', () => [{ data: cube }, { data: 'Oops' }]);
    await expect(obj.click()).rejects.toBeInstanceOf(AltTesterInvalidServerResponse);
    server.on('tapElement', () => [{ data: cube }]);
    await expect(obj.tap(1, 0.1, false)).resolves.toBeInstanceOf(AltObject);
  });

  it('setText defaults submit to false (binding default)', async () => {
    const { server, obj } = await withCube();
    server.on('setText', () => [{ data: cube }]);
    await obj.setText('hi');
    expect(strip(sent(server, 'setText')[0])).toEqual({ altObject: cube, value: 'hi', submit: false });
  });

  it('getParent and findObjectFromObject use id-anchored paths', async () => {
    const { server, obj } = await withCube();
    await obj.getParent();
    await obj.findObjectFromObject(By.NAME, 'Child');
    const paths = sent(server, 'findObject').map((c) => c.path);
    expect(paths.slice(1)).toEqual(['//*[@id=42]/..', '//*[@id=42]//Child']);
  });

  it('waitForComponentProperty compares like the Python binding', async () => {
    const { server, obj } = await withCube();
    let v = 0;
    server.on('getObjectComponentProperty', () => [{ data: v++ < 1 ? 'off' : [1, 2] }]);
    expect(await obj.waitForComponentProperty('C', 'p', [1, 2], 'A', 2, 0.01)).toEqual([1, 2]);
    server.on('getObjectComponentProperty', () => [{ data: { a: 1 } }]);
    expect(await obj.waitForComponentProperty('C', 'p', '{"a": 1}', 'A', 1, 0.01, true)).toEqual({ a: 1 });
    await expect(obj.waitForComponentProperty('C', 'p', 'never', 'A', 0.03, 0.01)).rejects.toBeInstanceOf(WaitTimeOutException);
  });
});

describe('binding AltDriver: commands', () => {
  it('input commands send the documented params and check "Ok"/"Finished"', async () => {
    const { server, driver } = await setup();
    const finish = () => [{ data: 'Ok' }, { data: 'Finished' }];
    for (const c of ['tapCoordinates', 'clickCoordinates', 'moveMouse', 'scroll', 'swipe', 'multipointSwipe', 'tilt']) server.on(c, finish);
    server.on('pressKeyboardKeys', () => [{ data: 'Ok' }, { data: 'Finished' }, { data: 'Finished' }]);
    server.on('beginTouch', () => [{ data: 3 }]);
    await driver.tap({ x: 1, y: 2 });
    await driver.click({ x: 1, y: 2 }, 2, 0.2);
    await driver.moveMouse({ x: 3, y: 4 }, 0.5);
    await driver.scroll({ x: 1, y: -2 });
    await driver.swipe({ x: 0, y: 0 }, { x: 5, y: 5 }, 1);
    await driver.holdButton({ x: 7, y: 7 }, 2);
    await driver.multipointSwipe([{ x: 0, y: 0 }, { x: 1, y: 1 }]);
    await driver.tilt({ x: 0, y: 1, z: 0 });
    await driver.pressKeys([97, 98]);
    expect(await driver.beginTouch({ x: 1, y: 1 })).toBe(3);
    await driver.keysDown([97]);
    await driver.keyUp(97);
    await driver.resetInput();
    expect(strip(sent(server, 'clickCoordinates')[0])).toEqual({ coordinates: { x: 1, y: 2 }, count: 2, interval: 0.2, wait: true });
    expect(strip(sent(server, 'scroll')[0])).toEqual({ speed: -2, speedHorizontal: 1, duration: 0.1, wait: true });
    expect(strip(sent(server, 'swipe')[1])).toEqual({ start: { x: 7, y: 7 }, end: { x: 7, y: 7 }, duration: 2, wait: true });
    expect(strip(sent(server, 'pressKeyboardKeys')[0])).toEqual({ keyCodes: [97, 98], power: 1, duration: 0.1, wait: true });
    expect(strip(sent(server, 'keysUp')[0])).toEqual({ keyCodes: [97] });
  });

  it('a wrong intermediate frame is a protocol error', async () => {
    const { server, driver } = await setup();
    server.on('swipe', () => [{ data: 'Nope' }, { data: 'Finished' }]);
    await expect(driver.swipe({ x: 0, y: 0 }, { x: 1, y: 1 })).rejects.toBeInstanceOf(AltTesterInvalidServerResponse);
  });

  it('scenes: loadScene waits for "Scene Loaded"; time scale parses Unreal strings', async () => {
    const { server, driver } = await setup();
    server.on('loadScene', () => [{ data: 'Ok' }, { data: 'Scene Loaded' }]);
    server.on('getTimeScale', () => [{ data: '0.5' }]);
    server.on('getAllScenes', () => [{ data: ['A', 'B'] }]);
    await driver.loadScene('B', false);
    expect(strip(sent(server, 'loadScene')[0])).toEqual({ sceneName: 'B', loadSingle: false });
    expect(await driver.getTimeScale()).toBe(0.5);
    expect(await driver.getAllScenes()).toEqual(['A', 'B']);
  });

  it('static members send altObject null or omit it', async () => {
    const { server, driver } = await setup();
    server.on('callComponentMethodForObject', () => [{ data: 1920 }]);
    server.on('getObjectComponentProperty', () => [{ data: 60 }]);
    expect(await driver.callStaticMethod('UnityEngine.Screen', 'get_width', 'UnityEngine.CoreModule')).toBe(1920);
    expect(await driver.getStaticProperty('UnityEngine.Application', 'targetFrameRate', 'UnityEngine.CoreModule')).toBe(60);
    await driver.setStaticProperty('C', 'p', 'A', { a: 1 });
    expect(sent(server, 'callComponentMethodForObject')[0]).not.toHaveProperty('altObject');
    expect(sent(server, 'getObjectComponentProperty')[0].altObject).toBeNull();
    expect(sent(server, 'setObjectComponentProperty')[0]).toMatchObject({ altObject: null, value: '{"a":1}' });
  });

  it('PlayerPrefs pick the value field from the key type', async () => {
    const { server, driver } = await setup();
    server.on('getKeyPlayerPref', (c) => [{ data: c.keyType === PlayerPrefKeyType.String ? 'x' : '7' }]);
    await driver.setKeyPlayerPref('a', 3);
    await driver.setKeyPlayerPref('b', 1.5);
    await driver.setKeyPlayerPref('c', 'txt');
    expect(sent(server, 'setKeyPlayerPref').map(strip)).toEqual([
      { keyName: 'a', keyType: 1, intValue: 3 },
      { keyName: 'b', keyType: 3, floatValue: 1.5 },
      { keyName: 'c', keyType: 2, stringValue: 'txt' },
    ]);
    expect(await driver.getIntKeyPlayerPref('a')).toBe(7);
    expect(await driver.getStringKeyPlayerPref('c')).toBe('x');
  });

  it('getPNGScreenshot decodes the second frame', async () => {
    const { server, driver } = await setup();
    server.on('getPNGScreenshot', () => [{ data: 'Ok' }, { data: btoa('\x89PNG') }]);
    const bytes = await driver.getPNGScreenshot();
    expect(Array.from(bytes.slice(1))).toEqual([0x50, 0x4e, 0x47]);
  });

  it('highlighted screenshot at coordinates returns the hit object or null', async () => {
    const { server, driver } = await setup();
    const shot = { textureSize: { x: 1, y: 1, z: 0 }, scaleDifference: { x: 1, y: 1 }, compressedImage: 'AA==' };
    server.on('hightlightObjectFromCoordinatesScreenshot', () => [{ data: cube }, { data: 'Ok' }, { data: shot }]);
    const r = await driver.getHighlightedScreenshotAt({ x: 1, y: 1 });
    expect(r.object?.id).toBe(42);
    expect(r.screenshot).toEqual(shot);
    server.on('hightlightObjectFromCoordinatesScreenshot', () => [{ data: { name: 'Null', id: 0 } }, { data: 'Ok' }, { data: shot }]);
    expect((await driver.getHighlightedScreenshotAt({ x: 1, y: 1 })).object).toBeNull();
  });

  it('delayAfterCommand pauses between commands', async () => {
    const { driver } = await setup();
    driver.setDelayAfterCommand(0.05);
    const started = Date.now();
    await driver.setTimeScale(1);
    await driver.setTimeScale(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
  });
});

describe('binding AltDriver: notifications', () => {
  it('activates on the first listener, parses payloads, deactivates on remove', async () => {
    const { server, driver } = await setup();
    const loads = vi.fn();
    const logs = vi.fn();
    await driver.addNotificationListener(NotificationType.LOADSCENE, loads);
    await driver.addNotificationListener(NotificationType.LOG, logs);
    await driver.addNotificationListener(NotificationType.LOG, logs, false);
    expect(sent(server, 'activateNotification').map((c) => c.notificationType)).toEqual([0, 2]);
    server.last().notify('loadSceneNotification', { sceneName: 'Game', loadSceneMode: 1 });
    server.last().notify('logNotification', { message: 'hi', stack_trace: 'at x', level: 2 });
    await flush();
    expect(loads).toHaveBeenCalledWith({ sceneName: 'Game', loadSceneMode: 1 });
    expect(logs).toHaveBeenCalledTimes(2);
    expect(logs).toHaveBeenCalledWith({ message: 'hi', stackTrace: 'at x', level: 2 });
    await driver.removeNotificationListener(NotificationType.LOADSCENE);
    expect(sent(server, 'deactivateNotification').map((c) => c.notificationType)).toEqual([0]);
    server.last().notify('loadSceneNotification', { sceneName: 'Other', loadSceneMode: 0 });
    await flush();
    expect(loads).toHaveBeenCalledTimes(1);
  });
});

describe('binding AltDriver: native elements', () => {
  const status = {
    mode: 'attached',
    sessionId: 'abc123',
    platform: 'android',
    device: 'Pixel 8',
    screen: { width: 1080, height: 2400 },
    scale: 1,
    gameRect: { x: 0, y: 0, width: 1080, height: 2340 },
    nativeOnTop: false,
    enabled: true,
  };

  it('nativeSession attach sends the hub, session and credentials and returns the status', async () => {
    const { server, driver } = await setup();
    server.on('nativeSession', () => [{ data: status }]);
    const result = await driver.nativeSession('attach', {
      hubUrl: 'https://ondemand.eu-central-1.saucelabs.com/wd/hub',
      sessionId: 'abc123',
      username: 'user',
      accessKey: 'key',
    });
    expect(strip(sent(server, 'nativeSession')[0])).toEqual({
      mode: 'attach',
      hubUrl: 'https://ondemand.eu-central-1.saucelabs.com/wd/hub',
      sessionId: 'abc123',
      username: 'user',
      accessKey: 'key',
    });
    expect(result).toEqual(status);
  });

  it('nativeSession attach never puts the hub credentials in a log line or an error, and still sends them', async () => {
    const lines: string[] = [];
    const record = (m: string) => lines.push(m);
    const logger = { debug: vi.fn(record), info: vi.fn(record), warn: vi.fn(record), error: vi.fn(record) };
    const { server, driver } = await setup({ enableLogging: logger });
    const credentials = { username: 'hub-user-7f2', accessKey: 'hub-key-c41' };
    const leaks = (text: string) => text.includes(credentials.username) || text.includes(credentials.accessKey);

    server.on('nativeSession', () => [{ data: status }]);
    await driver.nativeSession('attach', { hubUrl: 'https://hub', sessionId: 's', ...credentials });
    server.on('nativeSession', () => [{ error: { type: 'nativeSessionError', message: 'The hub refused the session.' } }]);
    const refused = await driver.nativeSession('attach', { hubUrl: 'https://hub', sessionId: 's', ...credentials }).catch((e: Error) => e);
    server.on('nativeSession', () => 'silent');
    const timedOut = await driver
      .nativeSession('attach', { hubUrl: 'https://hub', sessionId: 's', ...credentials, timeout: 0.03 })
      .catch((e: Error) => e);

    expect(refused).toBeInstanceOf(NativeSessionException);
    expect(timedOut).toBeInstanceOf(CommandResponseTimeoutException);
    for (const e of [refused, timedOut] as Error[]) expect(leaks(`${e.message} ${e.stack ?? ''} ${JSON.stringify(e)}`)).toBe(false);
    expect(lines.filter(leaks)).toEqual([]);
    for (const message of sent(server, 'nativeSession')) {
      expect([message.username, message.accessKey]).toEqual([credentials.username, credentials.accessKey]);
    }
  });

  it('nativeSession defaults to status and sends only the given options', async () => {
    const { server, driver } = await setup();
    server.on('nativeSession', (cmd) =>
      cmd.mode === 'end' ? [{ data: true }] : [{ data: cmd.mode === 'screenshot' ? { image: 'iVBORw0K', format: 'png' } : { mode: 'owned', enabled: true } }],
    );
    expect((await driver.nativeSession()).mode).toBe('owned');
    await driver.nativeSession('start', { provider: 'local', platform: 'Android', capabilities: { 'appium:udid': 'emulator-5554' } });
    expect((await driver.nativeSession('screenshot', { maxWidth: 540 })).image).toBe('iVBORw0K');
    expect(await driver.nativeSession('end')).toBe(true);
    expect(sent(server, 'nativeSession').map(strip)).toEqual([
      { mode: 'status' },
      { mode: 'start', provider: 'local', platform: 'Android', capabilities: { 'appium:udid': 'emulator-5554' } },
      { mode: 'screenshot', maxWidth: 540 },
      { mode: 'end' },
    ]);
  });

  it('nativeSession is sent to Unreal apps too (AltServer answers it)', async () => {
    const { server, driver } = await setup({ serverVersion: '1.2.1' });
    server.on('nativeSession', () => [{ data: { mode: 'none', enabled: true } }]);
    expect((await driver.nativeSession('status')).mode).toBe('none');
  });

  it('maps the native error types, and keeps unknown types readable', async () => {
    const { server, driver } = await setup();
    server.on('nativeSession', () => [{ error: { type: 'nativeNotEnabled', message: 'The native layer is not enabled.' } }]);
    const off = await driver.nativeSession().catch((e) => e);
    expect(off).toBeInstanceOf(NativeNotEnabledException);
    expect(off.message).toBe('The native layer is not enabled.');

    server.on('nativeSession', () => [{ error: { type: 'nativeSessionError', message: 'The Appium session expired.' } }]);
    expect(await driver.nativeSession().catch((e) => e)).toBeInstanceOf(NativeSessionException);

    server.on('findObject', () => [{ error: { type: 'notAvailableForNative', message: 'Not available for native elements.' } }]);
    const notNative = await driver.findObject(By.PATH, '/@native//Allow').catch((e) => e);
    expect(notNative).toBeInstanceOf(NotAvailableForNativeException);

    // How this driver (and every earlier one) reacts to an error type it doesn't know: a plain AltError
    // with the wire type and the server's message.
    server.on('nativeSession', () => [{ error: { type: 'someFutureError', message: 'A readable message.' } }]);
    const unknown = await driver.nativeSession().catch((e) => e);
    expect(unknown).toBeInstanceOf(AltError);
    expect(unknown.type).toBe('someFutureError');
    expect(unknown.message).toBe('A readable message.');
  });
});

describe('binding AltDriver: native session replies and timeouts', () => {
  it('reads the real start reply, with null gameRect and nativeOnTop before the first tree read', async () => {
    const { server, driver } = await setup();
    const reply = {
      enabled: true,
      mode: 'owned',
      sessionId: 's1',
      provider: null,
      platform: 'Android',
      platformVersion: null,
      device: null,
      udid: null,
      screen: { width: 1080, height: 2400 },
      scale: 1,
      gameRect: null,
      nativeOnTop: null,
    };
    server.on('nativeSession', () => [{ data: reply }]);
    const status = await driver.nativeSession('start');
    expect(status.gameRect).toBeNull();
    expect(status.nativeOnTop).toBeNull();
  });

  it('start waits for its own timeout (default 300 s), not the command response timeout', async () => {
    const { server, driver } = await setup({ commandResponseTimeout: 0.03 });
    server.on('nativeSession', (cmd, s) => {
      setTimeout(() => s.reply(cmd, { data: { mode: 'owned', enabled: true } }), 150);
      return 'silent';
    });
    expect((await driver.nativeSession('start')).mode).toBe('owned');
    expect(driver.getCommandResponseTimeout()).toBe(0.03);
  });

  it('maxRetries re-sends timed-out reads but never a start', async () => {
    const { server, driver } = await setup({ commandResponseTimeout: 0.03, maxRetries: 1 });
    server.on('getTimeScale', () => 'silent');
    server.on('nativeSession', () => 'silent');
    await expect(driver.getTimeScale()).rejects.toBeInstanceOf(CommandResponseTimeoutException);
    expect(sent(server, 'getTimeScale')).toHaveLength(2);
    await expect(driver.nativeSession('start', { timeout: 0.03 })).rejects.toBeInstanceOf(CommandResponseTimeoutException);
    expect(sent(server, 'nativeSession')).toHaveLength(1);
  });
});
