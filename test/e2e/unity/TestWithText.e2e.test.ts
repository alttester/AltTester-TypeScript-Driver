// withText compatibility against the real sample game (not a port of a C# test). The flag asks the SDK to put each
// object's text on the rows of getAllLoadedScenesAndObjects and findObjects (workspace plan
// docs/plans/2026-12-12-bulk-object-texts-plan.md).
//
// Which expectations apply is decided by what the game answers, not by the release name or the SDK version: a
// development build keeps reporting the last released version until the next release. Each test asks with the flag
// and checks the reply:
//   - no row has `text` (an SDK that predates the flag, such as 2.4.1): the reply must be the same rows as without
//     the flag, with no `text` key anywhere, rowsCarryText false, no error and no hang;
//   - rows carry `text` (an SDK with the flag): every row has the key, and each text equals what getText returns for
//     that object (null where getText fails because the object has no text).
// A hang fails the test through the 5 second command response timeout that useTestBase sets.
import { describe, expect, it } from 'vitest';
import { AltException, By, rowsCarryText, type AltObject } from '../../../src/binding';
import { Scenes } from './setup';
import { useTestBase } from './testBase';

type Mode = 'old SDK (no text)' | 'SDK with withText';

const modeOf = (rows: readonly { text?: string | null }[]): Mode => (rowsCarryText(rows) ? 'SDK with withText' : 'old SDK (no text)');

/** Identity of a row, without fields that can change between two calls (enabled, positions). */
const key = (r: { id: number; name: string; transformId: number; transformParentId: number; type: string }) =>
  `${r.id}|${r.name}|${r.transformId}|${r.transformParentId}|${r.type}`;

const keys = (rows: readonly Parameters<typeof key>[0][]) => rows.map(key).sort();

/** What getText returns for the object, or null when the SDK refuses (no text component). */
async function textOf(object: AltObject): Promise<string | null> {
  try {
    return await object.getText();
  } catch (e) {
    if (e instanceof AltException) return null;
    throw e;
  }
}

function expectNoTextKey(rows: readonly object[]): void {
  const withKey = rows.filter((r) => 'text' in r);
  expect(withKey, `rows with a text key: ${JSON.stringify(withKey.slice(0, 5))}`).toHaveLength(0);
}

/** Every element's text matches getText on that element. Returns the texts by id. */
async function expectTextsMatchGetText(elements: readonly AltObject[]): Promise<Map<number, string | null>> {
  const byId = new Map<number, string | null>();
  const mismatches: string[] = [];
  for (const element of elements) {
    expect('text' in element, `${element.name} (${element.id}) has no text key`).toBe(true);
    const expected = await textOf(element);
    if (element.text !== expected) mismatches.push(`${element.name} (${element.id}): text ${JSON.stringify(element.text)}, getText ${JSON.stringify(expected)}`);
    byId.set(element.id, element.text ?? null);
  }
  expect(mismatches, mismatches.join('\n')).toHaveLength(0);
  return byId;
}

describe('TestWithText', () => {
  const getDriver = useTestBase(Scenes.Scene01);

  it('getAllLoadedScenesAndObjects with withText', async () => {
    const altDriver = getDriver();
    const plain = await altDriver.getAllLoadedScenesAndObjects(true);
    const withText = await altDriver.getAllLoadedScenesAndObjects(true, { withText: true });
    const mode = modeOf(withText);
    console.log(`getAllLoadedScenesAndObjects withText: ${mode}, ${withText.length} rows`);

    expect(keys(withText)).toEqual(keys(plain));
    expectNoTextKey(plain);

    if (mode === 'old SDK (no text)') {
      expectNoTextKey(withText);
      expect(rowsCarryText(withText)).toBe(false);
      return;
    }

    // Every row carries the key, scene markers included (null).
    const missing = withText.filter((r) => !('text' in r));
    expect(missing.map(key), 'rows without a text key').toEqual([]);
    for (const marker of withText.filter((r) => r.id === 0 && r.transformId === 0)) expect(marker.text).toBeNull();

    // Each GameObject row's text equals getText on it.
    const elements = await altDriver.getAllElements(By.NAME, '', true);
    const byId = new Map(elements.map((e) => [e.id, e]));
    const mismatches: string[] = [];
    for (const row of withText) {
      const element = byId.get(row.id);
      if (!element || row.id === 0) continue;
      const expected = await textOf(element);
      if (row.text !== expected) mismatches.push(`${row.name} (${row.id}): text ${JSON.stringify(row.text)}, getText ${JSON.stringify(expected)}`);
    }
    expect(mismatches, mismatches.join('\n')).toHaveLength(0);
  });

  it('getAllElements with withText', async () => {
    const altDriver = getDriver();
    const plain = await altDriver.getAllElements(By.NAME, '', true);
    const withText = await altDriver.getAllElements(By.NAME, '', true, { withText: true });
    const mode = modeOf(withText);
    console.log(`getAllElements withText: ${mode}, ${withText.length} objects`);

    expect(keys(withText)).toEqual(keys(plain));
    expectNoTextKey(plain);

    if (mode === 'old SDK (no text)') {
      expectNoTextKey(withText);
      expect(withText.every((o) => o.text === undefined)).toBe(true);
      return;
    }
    await expectTextsMatchGetText(withText);
  });

  it('findObjects and findObjectsWhichContain with withText', async () => {
    const altDriver = getDriver();
    const cases: [string, () => Promise<AltObject[]>, () => Promise<AltObject[]>][] = [
      [
        'findObjects //Canvas//*',
        () => altDriver.findObjects(By.PATH, '//Canvas//*'),
        () => altDriver.findObjects(By.PATH, '//Canvas//*', By.NAME, '', true, { withText: true }),
      ],
      [
        'findObjectsWhichContain name "Button"',
        () => altDriver.findObjectsWhichContain(By.NAME, 'Button'),
        () => altDriver.findObjectsWhichContain(By.NAME, 'Button', By.NAME, '', true, { withText: true }),
      ],
    ];
    for (const [label, find, findWithText] of cases) {
      const plain = await find();
      const withText = await findWithText();
      const mode = modeOf(withText);
      console.log(`${label} withText: ${mode}, ${withText.length} objects`);
      expect(withText.length, label).toBeGreaterThan(0);
      expect(keys(withText), label).toEqual(keys(plain));
      if (mode === 'old SDK (no text)') {
        expectNoTextKey(withText);
        continue;
      }
      await expectTextsMatchGetText(withText);
    }
  });

  it('an object from a withText reply works in later commands', async () => {
    const altDriver = getDriver();
    const [uiButton] = await altDriver.findObjects(By.NAME, 'UIButton', By.NAME, '', true, { withText: true });
    expect(uiButton, 'UIButton not found').toBeDefined();
    // toJSON is what later commands send as altObject: the 14 wire fields, never text.
    expect(Object.keys(uiButton.toJSON())).not.toContain('text');
    await uiButton.click();
    await uiButton.updateObject();

    const [capsuleInfo] = await altDriver.findObjects(By.NAME, 'CapsuleInfo', By.NAME, '', true, { withText: true });
    expect(capsuleInfo, 'CapsuleInfo not found').toBeDefined();
    const text = await capsuleInfo.getText();
    expect(text).toBe('UIButton clicked to jump capsule!');
    if (capsuleInfo.text !== undefined) {
      // The reply was read right after the tap, so it may hold the text from just before or after it changed;
      // a fresh withText read must match getText.
      const [again] = await altDriver.findObjects(By.NAME, 'CapsuleInfo', By.NAME, '', true, { withText: true });
      expect(again.text).toBe(text);
    }
  });
});
