import { requireNativeModule } from 'expo-modules-core';

/**
 * Native core of BT Player — unified playback engine (Media3), DSP chain,
 * FFT visualizer, Bluetooth device monitor, anti-kill helpers and the
 * ACTION_SEND receiver.
 */
const BtPlayerCore = requireNativeModule('BtPlayerCore');

export default BtPlayerCore;
