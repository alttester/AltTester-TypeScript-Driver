// Typed wrappers for the commands the inspector uses. Method names are the wire commandNames
// (including the "hightlight" typo). Defaults follow AltTester Desktop.

import { AltError, type AltSocket, type CommandKind } from './AltSocket';
import { isCommandAvailable, isUnavailable, UNAVAILABLE, type GameEngine, type Unavailable } from './engine';
import {
  By,
  Selection,
  type AltColor,
  type AltComponent,
  type AltObject,
  type AltObjectLight,
  type AltProperty,
  type AltVector2,
  nativeSessionParams,
  nativeSessionSendOptions,
  type NativeAttachOptions,
  type NativeScreenshot,
  type NativeScreenshotOptions,
  type NativeSessionMode,
  type NativeSessionOptions,
  type NativeSessionStatus,
  type NativeStartOptions,
  type ScreenshotPayload,
} from './types';

export const HIGHLIGHT_COLOR: AltColor = { r: 1, g: 0, b: 0, a: 1 };
export const HIGHLIGHT_WIDTH = 1.05;
export const SCREENSHOT_QUALITY = 100;
const SIZE_IGNORED: AltVector2 = { x: 0, y: 0 };
const ALL_PATH = '//*';

export const ALTID = {
  component: 'AltTester.AltTesterUnitySDK.AltId',
  property: 'altID',
  assembly: 'AltTester.AltTesterUnitySDK',
  maxDepth: 1,
} as const;

export interface WithTextOptions {
  /**
   * Ask the SDK to put each object's text on its row (`text`: string, or null when it has none), in the
   * same command. Default false, which sends the request exactly as before.
   */
  withText?: boolean;
}

/** Adds `withText: true` to find-type params when asked; leaves them unchanged otherwise. */
export function withTextParam(params: Record<string, unknown>, options: WithTextOptions = {}): Record<string, unknown> {
  return options.withText ? { ...params, withText: true } : params;
}

export interface HighlightAtResult {
  /** null when nothing was hit (the app sends {name:"Null", id:0}). */
  object: AltObject | null;
  screenshot: ScreenshotPayload;
}

export class AltDriver {
  private _camera: string | null = null;

  constructor(
    private readonly socket: AltSocket,
    readonly engine: GameEngine,
  ) {}

  /** Camera used by find-type commands; null means all cameras. */
  get camera(): string | null {
    return this._camera;
  }

  setCamera(name: string | null): void {
    this._camera = name || null;
  }

  // ---- hierarchy and objects ----

  /**
   * Flat depth-first rows; `enabled: true` returns active objects only. With `withText`, each row also
   * carries `text` (string or null) on SDKs that support it; older SDKs ignore the flag (see `rowsCarryText`).
   */
  async getAllLoadedScenesAndObjects(enabled = true, options: WithTextOptions = {}): Promise<AltObjectLight[]> {
    const params = withTextParam(this.findParams(ALL_PATH, enabled), options);
    const rows = await this.send<Record<string, unknown>[]>('getAllLoadedScenesAndObjects', params);
    return rows.map(normalizeLightObject);
  }

  /** Finds an object by id (pass transformId for UIToolkit elements, as Desktop does). */
  findObject(id: number, enabled = true): Promise<AltObject> {
    return this.send('findObject', this.findParams(`//*[@id=${id}]`, enabled));
  }

  async findObjectAtCoordinates(coordinates: AltVector2): Promise<AltObject | null> {
    return (await this.send<AltObject | null>('findObjectAtCoordinates', { coordinates })) ?? null;
  }

  getAllActiveCameras(): Promise<AltObject[]> {
    return this.send('getAllActiveCameras');
  }

  // ---- screenshots ----

  getScreenshot(quality = SCREENSHOT_QUALITY): Promise<ScreenshotPayload> {
    return this.send('getScreenshot', { size: SIZE_IGNORED, quality }, { responses: 2 });
  }

  hightlightObjectScreenshot(
    altObjectId: number,
    color: AltColor = HIGHLIGHT_COLOR,
    width = HIGHLIGHT_WIDTH,
    quality = SCREENSHOT_QUALITY,
  ): Promise<ScreenshotPayload> {
    return this.send('hightlightObjectScreenshot', { altObjectId, color, width, size: SIZE_IGNORED, quality }, { responses: 2 });
  }

  /**
   * Repeated calls at the same point cycle through stacked hits (app-side state). So this is sent as an
   * input command: a retry, or two clicks collapsed into one, would land on the wrong stacked object.
   */
  hightlightObjectFromCoordinatesScreenshot(
    coordinates: AltVector2,
    color: AltColor = HIGHLIGHT_COLOR,
    width = HIGHLIGHT_WIDTH,
    quality = SCREENSHOT_QUALITY,
  ): Promise<HighlightAtResult> {
    return this.send(
      'hightlightObjectFromCoordinatesScreenshot',
      { coordinates, color, width, size: SIZE_IGNORED, quality },
      {
        kind: 'input',
        responses: 3,
        select: (frames) => {
          const hit = frames[0] as AltObject | null;
          const object = hit && !(hit.name === 'Null' && hit.id === 0) ? hit : null;
          return { object, screenshot: frames[2] as ScreenshotPayload };
        },
      },
    );
  }

  // ---- object details ----

  getAllComponents(altObjectId: number): Promise<AltComponent[]> {
    return this.send('getAllComponents', { altObjectId });
  }

  getAllProperties(altObjectId: number, altComponent: AltComponent, selection: Selection = Selection.ALL): Promise<AltProperty[]> {
    return this.send('getAllProperties', { altObjectId, altComponent, altPropertiesSelections: selection });
  }

  /** Unity only. */
  getAllFields(
    altObjectId: number,
    altComponent: AltComponent,
    selection: Selection = Selection.ALL,
  ): Promise<AltProperty[] | Unavailable> {
    return this.sendOptional('getAllFields', { altObjectId, altComponent, altFieldsSelections: selection });
  }

  getAllMethods(altComponent: AltComponent, selection: Selection = Selection.ALL): Promise<string[]> {
    return this.send('getAllMethods', { altComponent, methodSelection: selection });
  }

  /** UI Toolkit elements; Unity only. */
  getAllVisualElementProperty(altObject: AltObject): Promise<Record<string, unknown> | Unavailable> {
    return this.sendOptional('getAllVisualElementProperty', { altObject });
  }

  getObjectComponentProperty<T = unknown>(
    altObject: AltObject,
    component: string,
    property: string,
    assembly: string,
    maxDepth = 1,
  ): Promise<T | Unavailable> {
    return this.sendOptional('getObjectComponentProperty', { altObject, component, property, assembly, maxDepth });
  }

  /**
   * The object's AltId, or null when it has none (Unity: componentNotFound/propertyNotFound;
   * Unreal answers "-1"). Unreal supports the altID property through its own UAltIdComponent.
   */
  async getAltId(altObject: AltObject): Promise<string | null | Unavailable> {
    try {
      const v = await this.getObjectComponentProperty<unknown>(altObject, ALTID.component, ALTID.property, ALTID.assembly, ALTID.maxDepth);
      if (isUnavailable(v)) return UNAVAILABLE;
      if (v == null || typeof v === 'object' || v === '' || v === '-1') return null;
      return String(v);
    } catch (e) {
      if (e instanceof AltError && (e.type === 'componentNotFound' || e.type === 'propertyNotFound')) return null;
      throw e;
    }
  }

  getText(altObject: AltObject): Promise<string> {
    return this.send('getText', { altObject });
  }

  setText(altObject: AltObject, value: string, submit = true): Promise<AltObject> {
    return this.send('setText', { altObject, value, submit }, { kind: 'input' });
  }

  // ---- input ----

  async tapCoordinates(coordinates: AltVector2, count = 1, interval = 0.1, wait = true): Promise<void> {
    await this.send('tapCoordinates', { coordinates, count, interval, wait }, { kind: 'input', responses: wait ? 2 : 1 });
  }

  /** Returns the finger id. */
  beginTouch(coordinates: AltVector2): Promise<number> {
    return this.send('beginTouch', { coordinates }, { kind: 'input' });
  }

  async moveTouch(fingerId: number, coordinates: AltVector2): Promise<void> {
    await this.send('moveTouch', { fingerId, coordinates }, { kind: 'input' });
  }

  async endTouch(fingerId: number): Promise<void> {
    await this.send('endTouch', { fingerId }, { kind: 'input' });
  }

  async pressKeyboardKeys(keyCodes: number[], power = 1, duration = 0.1, wait = true): Promise<void> {
    await this.send(
      'pressKeyboardKeys',
      { keyCodes, power, duration, wait },
      { kind: 'input', responses: wait ? 1 + keyCodes.length : 1 },
    );
  }

  // ---- time ----

  async setTimeScale(timeScale: number): Promise<void> {
    await this.send('setTimeScale', { timeScale }, { kind: 'input' });
  }

  /** Unity replies with a number; Unreal replies with a string such as "1.0". */
  async getTimeScale(): Promise<number> {
    const raw = await this.send<number | string>('getTimeScale');
    const value = typeof raw === 'number' ? raw : Number.parseFloat(raw);
    if (!Number.isFinite(value)) throw new AltError('invalidResponse', `getTimeScale returned ${JSON.stringify(raw)}`);
    return value;
  }

  // ---- native elements ----

  /**
   * Starts, attaches to, reports on or ends the Appium session AltServer uses for native elements (system
   * dialogs, OS sheets), or takes a device screenshot through it. AltServer answers this command itself.
   * Native finds and actions then use the usual calls with `/@native` paths.
   * @throws NativeNotEnabledException when the server's native layer is off, or the licence lacks it.
   * @throws NativeSessionException when no session could be started, the hub refused it, or it expired.
   */
  nativeSession(mode: 'attach', options: NativeAttachOptions): Promise<NativeSessionStatus>;
  nativeSession(mode: 'start', options?: NativeStartOptions): Promise<NativeSessionStatus>;
  nativeSession(mode?: 'status'): Promise<NativeSessionStatus>;
  nativeSession(mode: 'screenshot', options?: NativeScreenshotOptions): Promise<NativeScreenshot>;
  nativeSession(mode: 'end'): Promise<boolean>;
  async nativeSession(
    mode: NativeSessionMode = 'status',
    options: NativeSessionOptions = {},
  ): Promise<NativeSessionStatus | NativeScreenshot | boolean> {
    return this.send('nativeSession', nativeSessionParams(mode, options), nativeSessionSendOptions(mode, options));
  }

  // ---- internals ----

  /** path, cameraBy and cameraPath are always non-null: AltServer reads them outside try/catch. */
  private findParams(path: string, enabled: boolean): Record<string, unknown> {
    return { path, cameraBy: By.NAME, cameraPath: this._camera ? `//${this._camera}` : ALL_PATH, enabled };
  }

  private send<T>(
    commandName: string,
    params?: Record<string, unknown>,
    opts: { kind?: CommandKind; responses?: number; timeoutMs?: number; select?: (frames: unknown[]) => T } = {},
  ): Promise<T> {
    return this.socket.send<T>({ commandName, params, ...opts });
  }

  /** Resolves UNAVAILABLE without sending when the engine lacks the command, or on invalidCommand. */
  private async sendOptional<T>(commandName: string, params: Record<string, unknown>): Promise<T | Unavailable> {
    if (!isCommandAvailable(this.engine, commandName)) return UNAVAILABLE;
    try {
      return await this.send<T>(commandName, params);
    } catch (e) {
      if (e instanceof AltError && e.type === 'invalidCommand') return UNAVAILABLE;
      throw e;
    }
  }
}

/**
 * The Unreal SDK serializes the light object through Unreal's JSON converter, which writes the id as
 * "iD" and has no "type" field. Desktop's C# reader ignores key case, so it never noticed.
 */
export function normalizeLightObject(row: Record<string, unknown>): AltObjectLight {
  const { iD, Text, ...r } = row as Partial<AltObjectLight> & { iD?: number; Text?: unknown };
  const out = { ...r, id: r.id ?? iD ?? 0, type: r.type ?? '' } as AltObjectLight;
  const text = readText(row);
  if (text === undefined) delete out.text;
  else out.text = text;
  return out;
}

/**
 * The `text` of a reply row: a string, null when the object has no text, or undefined when the row
 * has no text key (an SDK that predates `withText`). Reads "Text" too, in case an Unreal SDK writes the
 * key through FJsonObjectConverter's casing; the 1.4 SDK sets "text" itself.
 */
export function readText(row: Record<string, unknown>): string | null | undefined {
  const value = 'text' in row ? row.text : 'Text' in row ? row.Text : undefined;
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : null;
}

/**
 * True when a reply's rows carry texts, that is, the SDK honoured `withText`: some row has a `text`
 * key (null counts). False for an SDK that ignores the flag; fall back to per-object `getText` then.
 * An empty reply gives false, because it proves nothing.
 */
export function rowsCarryText(rows: readonly { text?: string | null }[]): boolean {
  return rows.some((r) => r.text !== undefined);
}

