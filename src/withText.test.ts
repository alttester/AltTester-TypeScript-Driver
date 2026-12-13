// withText on the hierarchy and findObjects commands (docs/plans/2026-12-12-bulk-object-texts-plan.md
// in the workspace): the flag is sent only when asked, `text` is kept on the rows, and rows from an SDK
// that ignores the flag stay without the key so clients can fall back to per-object getText.
import { describe, expect, it } from 'vitest';
import { FakeAltServer } from '../test/fakeAltServer';
import { AltSocket } from './AltSocket';
import { AltDriver, normalizeLightObject, readText, rowsCarryText, withTextParam } from './commands';
import { type GameEngine } from './engine';
import { buildHierarchy } from './hierarchy';

async function setup(engine: GameEngine = 'unity') {
  const server = new FakeAltServer();
  const socket = await AltSocket.connect({ host: 'localhost', port: 13000, secure: false, WebSocketImpl: server.WebSocket });
  return { server, socket, driver: new AltDriver(socket, engine) };
}

// The reply shape from the plan: every row has `text`, scene markers included (null).
const unityRows = [
  { name: 'Main', id: 0, transformId: 0, transformParentId: 0, type: '', enabled: true, idCamera: 0, text: null },
  { name: 'Title', id: 21734, transformId: 21736, transformParentId: 21720, type: '', enabled: true, idCamera: 0, text: 'Settings' },
  { name: 'Input', id: 21740, transformId: 21742, transformParentId: 21720, type: '', enabled: true, idCamera: 0, text: '' },
];
// Unreal writes the id as "iD", has no "type", and the SDK adds "text" with SetField.
const unrealRows = [
  { name: 'World', iD: 0, transformId: 0, transformParentId: 0, enabled: true, idCamera: 0, text: null },
  { name: 'TitleText', iD: 39583, transformId: 39583, transformParentId: 39579, enabled: true, idCamera: 0, text: 'Video' },
];

describe('withTextParam', () => {
  it('adds withText: true only when asked', () => {
    const p = { path: '//*', enabled: true };
    expect(withTextParam(p)).toBe(p);
    expect(withTextParam(p, { withText: false })).toBe(p);
    expect(withTextParam(p, { withText: true })).toEqual({ path: '//*', enabled: true, withText: true });
  });
});

describe('protocol getAllLoadedScenesAndObjects withText', () => {
  it('sends no withText key by default, so the request is unchanged', async () => {
    const { server, socket, driver } = await setup();
    server.on('getAllLoadedScenesAndObjects', () => [{ data: [] }]);
    await driver.getAllLoadedScenesAndObjects();
    await driver.getAllLoadedScenesAndObjects(true, { withText: false });
    for (const cmd of server.commandsNamed('getAllLoadedScenesAndObjects')) expect(cmd).not.toHaveProperty('withText');
    socket.close();
  });

  it('sends withText: true and keeps text on Unity rows, null and "" included', async () => {
    const { server, socket, driver } = await setup();
    server.on('getAllLoadedScenesAndObjects', () => [{ data: unityRows }]);
    const rows = await driver.getAllLoadedScenesAndObjects(false, { withText: true });
    const [cmd] = server.commandsNamed('getAllLoadedScenesAndObjects');
    expect(cmd).toMatchObject({ path: '//*', cameraBy: 2, cameraPath: '//*', enabled: false, withText: true });
    expect(rows.map((r) => r.text)).toEqual([null, 'Settings', '']);
    expect(rowsCarryText(rows)).toBe(true);
    socket.close();
  });

  it('keeps text on Unreal rows next to the "iD" normalisation', async () => {
    const { server, socket, driver } = await setup('unreal');
    server.on('getAllLoadedScenesAndObjects', () => [{ data: unrealRows }]);
    const rows = await driver.getAllLoadedScenesAndObjects(true, { withText: true });
    expect(rows[1]).toEqual({ name: 'TitleText', id: 39583, transformId: 39583, transformParentId: 39579, enabled: true, idCamera: 0, type: '', text: 'Video' });
    expect(rows[0].text).toBeNull();
    expect(rowsCarryText(rows)).toBe(true);
    socket.close();
  });

  it('leaves text undefined (no key) when an older SDK ignores the flag', async () => {
    const { server, socket, driver } = await setup();
    server.on('getAllLoadedScenesAndObjects', () => [{ data: unityRows.map(({ text: _t, ...r }) => r) }]);
    const rows = await driver.getAllLoadedScenesAndObjects(true, { withText: true });
    for (const r of rows) expect(r).not.toHaveProperty('text');
    expect(rowsCarryText(rows)).toBe(false);
    socket.close();
  });
});

describe('normalizeLightObject and readText', () => {
  it('reads "text", then "Text", and maps non-strings to null', () => {
    expect(readText({ text: 'a' })).toBe('a');
    expect(readText({ text: null })).toBeNull();
    expect(readText({ Text: 'b' })).toBe('b');
    expect(readText({ text: 5 })).toBeNull();
    expect(readText({ name: 'x' })).toBeUndefined();
    expect(readText({ text: undefined })).toBeUndefined();
  });

  it('writes a "Text" key as "text" and never adds a text key that was not sent', () => {
    expect(normalizeLightObject({ name: 'A', iD: 3, Text: 'Play' })).toEqual({ name: 'A', id: 3, type: '', text: 'Play' });
    expect(normalizeLightObject({ name: 'A', id: 3 })).toEqual({ name: 'A', id: 3, type: '' });
    expect('text' in normalizeLightObject({ name: 'A', id: 3 })).toBe(false);
  });
});

describe('rowsCarryText', () => {
  it('is true when any row has the key, even if every text is null', () => {
    expect(rowsCarryText([{}, { text: null }])).toBe(true);
    expect(rowsCarryText([{}, {}])).toBe(false);
    expect(rowsCarryText([])).toBe(false);
  });
});

describe('buildHierarchy with texts', () => {
  it('nodes carry the row text unchanged', () => {
    const [scene] = buildHierarchy(unityRows.map(normalizeLightObject));
    expect(scene.object.text).toBeNull();
    expect(scene.children.map((n) => n.object.text)).toEqual(['Settings', '']);
  });
});
