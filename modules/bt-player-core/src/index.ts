import { requireNativeModule, requireNativeViewManager } from 'expo-modules-core';

/**
 * Native core of BT Player — unified playback engine (Media3), DSP chain,
 * FFT visualizer, Musungo device monitor, anti-kill helpers and the
 * ACTION_SEND receiver.
 */
const BtPlayerCore = requireNativeModule('BtPlayerCore');

/**
 * ENGINE 2: native media3 surface hosting the FFmpeg (NextLib) renderers —
 * `active` binds the shared VideoEngine player to this view.
 */
export const BtVideoView = requireNativeViewManager<{
  active?: boolean;
  contentFit?: 'contain' | 'cover';
  style?: unknown;
}>('BtPlayerCore', 'BtVideoView');

export default BtPlayerCore;
