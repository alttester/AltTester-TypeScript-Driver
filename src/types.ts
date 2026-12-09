// Wire types for the inspector's commands (DRV/Common/*.cs). Enums travel as ints.

export interface AltVector2 {
  x: number;
  y: number;
}

export interface AltVector3 {
  x: number;
  y: number;
  z: number;
}

export interface AltColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface AltObject {
  name: string;
  id: number;
  x: number;
  y: number;
  z: number;
  mobileY: number;
  type: string;
  enabled: boolean;
  worldX: number;
  worldY: number;
  worldZ: number;
  idCamera: number;
  transformParentId: number;
  transformId: number;
  /**
   * The object's text, present only when the request set `withText` and the SDK supports it
   * (Unity SDK 2.5+, Unreal SDK 1.4+): a string, or null when the object has no text component.
   * Absent (undefined) when the SDK predates `withText`; see `rowsCarryText`.
   */
  text?: string | null;
}

export interface AltObjectLight {
  name: string;
  id: number;
  enabled: boolean;
  idCamera: number;
  transformParentId: number;
  transformId: number;
  type: string;
  /**
   * The object's text, present only when the request set `withText` and the SDK supports it
   * (Unity SDK 2.5+, Unreal SDK 1.4+): a string, or null when the object has no text component.
   * Absent (undefined) when the SDK predates `withText`; see `rowsCarryText`.
   */
  text?: string | null;
}

export interface AltComponent {
  componentName: string;
  assemblyName: string;
}

/** AltPropertyType: 0 PRIMITIVE, 1 OBJECT, 2 ARRAY. */
export type AltPropertyType = 0 | 1 | 2;

export interface AltProperty {
  name: string;
  value: string;
  type: AltPropertyType;
}

/** AltPropertiesSelections / AltFieldsSelections / AltMethodSelection share these values. */
export const Selection = { DECLARED: 0, INHERITED: 1, ALL: 2 } as const;
export type Selection = (typeof Selection)[keyof typeof Selection];

/** The By enum. */
export const By = { TAG: 0, LAYER: 1, NAME: 2, COMPONENT: 3, PATH: 4, ID: 5, TEXT: 6 } as const;
export type By = (typeof By)[keyof typeof By];

export interface ScreenshotPayload {
  textureSize: AltVector3;
  scaleDifference: AltVector2;
  /** Base64 JPEG. */
  compressedImage: string;
}

// ---- native elements (nativeSession, answered by AltServer itself) ----

export type NativeSessionMode = 'attach' | 'start' | 'status' | 'screenshot' | 'end';

/** attach: use an Appium session the test already has. The server never ends it. */
export interface NativeAttachOptions {
  /** The Appium hub, e.g. https://ondemand.eu-central-1.saucelabs.com/wd/hub. Must be in the server's allow-list. */
  hubUrl: string;
  sessionId: string;
  username?: string;
  /** Kept by the server in memory for this session only. */
  accessKey?: string;
}

/** start: let the server start a session from its configuration, with no app launch. */
export interface NativeStartOptions {
  /** A provider name from the server's configuration; omitted means the default provider. */
  provider?: string;
  /** 'Android' or 'iOS'; omitted means the platform the app reports. */
  platform?: 'Android' | 'iOS';
  /** Capability overrides the provider allows, e.g. { 'appium:udid': 'emulator-5554' }. */
  capabilities?: Record<string, unknown>;
}

export interface NativeScreenshotOptions {
  /** Scale the PNG down to this width. */
  maxWidth?: number;
}

export type NativeSessionOptions = Partial<NativeAttachOptions> & NativeStartOptions & NativeScreenshotOptions;

/** The answer to attach, start and status. */
export interface NativeSessionStatus {
  /** Whether the server's native layer is on; `reason` says why not. */
  enabled: boolean;
  reason?: string;
  mode: 'none' | 'owned' | 'attached' | 'expired';
  sessionId?: string;
  provider?: string;
  defaultProvider?: string;
  platform?: string;
  platformVersion?: string;
  device?: string;
  udid?: string;
  screen?: { width: number; height: number };
  scale?: number;
  gameRect?: { x: number; y: number; width: number; height: number };
  nativeOnTop?: boolean;
}

/** The answer to screenshot. */
export interface NativeScreenshot {
  seq: number;
  takenAt: string;
  format: 'png';
  /** Base64 PNG. */
  image: string;
  width: number;
  height: number;
}

/** The nativeSession params for a mode: only the options that were given. */
export function nativeSessionParams(mode: NativeSessionMode, options: NativeSessionOptions = {}): Record<string, unknown> {
  const params: Record<string, unknown> = { mode };
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined && value !== null) params[key] = value;
  }
  return params;
}
