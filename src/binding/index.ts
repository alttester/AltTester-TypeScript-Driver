// @alttester/driver/binding: the AltTester driver API (same surface as the Python, C# and Java bindings).
export { AltDriver } from './AltDriver';
export type { AltDriverOptions, HighlightedScreenshotAt, LoadSceneNotificationResult, LogNotificationResult, NotificationResults } from './AltDriver';
export { AltObject } from './AltObject';
export { AltKeyCode } from './AltKeyCode';
export { AltLoadSceneMode, AltLogger, AltLogLevel, NotificationType, PlayerPrefKeyType } from './enums';
export { consoleLogger, silentLogger, type AltDriverLogger } from './logger';
export { pathContains, pathFor, pathFromObject } from './paths';
export { BINDING_VERSION } from './version';
export * from '../errors';
export { By, NATIVE_SESSION_TIMEOUT_SECONDS, Selection } from '../types';
export { rowsCarryText, type WithTextOptions } from '../commands';
export type {
  AltColor,
  AltComponent,
  AltObjectLight,
  AltProperty,
  AltPropertyType,
  AltVector2,
  AltVector3,
  NativeAttachOptions,
  NativeScreenshot,
  NativeScreenshotOptions,
  NativeSessionMode,
  NativeSessionOptions,
  NativeSessionStatus,
  NativeSessionTimeoutOption,
  NativeStartOptions,
  ScreenshotPayload,
} from '../types';
export type { GameEngine } from '../engine';
export type { CloseInfo, CloseKind } from '../closeCodes';
export type { WebSocketCtor, WebSocketLike } from '../socketTypes';
