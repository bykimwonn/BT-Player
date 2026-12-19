package com.btplayer.core

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler
import android.os.Looper

/**
 * Watches Android audio-route changes and reports the active output name/type.
 * A true `connected` flag is emitted only for a newly-added Bluetooth route,
 * allowing JS to resume audio only for devices the user explicitly selected.
 */
class BluetoothProfileMonitor(private val context: Context) {

  interface Listener {
    fun onOutputDeviceChanged(name: String, isBuiltinSpeaker: Boolean, isBluetooth: Boolean, connected: Boolean)
  }

  var listener: Listener? = null
  private var registered = false

  private val callback = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
      val current = currentOutput()
      val justConnected = addedDevices.firstOrNull { it.id == current?.id && isBluetoothType(it.type) }
      emitCurrent(connectedDevice = justConnected)
    }

    override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
      emitCurrent()
    }
  }

  fun start() {
    if (registered) return
    val am = context.getSystemService(AudioManager::class.java)
    am.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
    registered = true
    emitCurrent()
  }

  fun stop() {
    if (!registered) return
    val am = context.getSystemService(AudioManager::class.java)
    am.unregisterAudioDeviceCallback(callback)
    registered = false
  }

  fun currentOutput(): AudioDeviceInfo? {
    val am = context.getSystemService(AudioManager::class.java)
    val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
      .filter { it.isSink && isPrimaryOutput(it) }
    // Android always reports the built-in speaker as available; prefer a
    // connected external route so device naming and per-headset profiles work.
    return outputs.firstOrNull { isBluetoothType(it.type) }
      ?: outputs.firstOrNull { isWiredOrUsb(it.type) }
      ?: outputs.firstOrNull()
  }

  fun currentOutputInfo(): Map<String, Any?> {
    val device = currentOutput()
    return mapOf(
      "name" to (device?.productName?.toString() ?: "Unknown output"),
      "isBuiltinSpeaker" to (device?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER),
      "isBluetooth" to isBluetoothType(device?.type),
      "connected" to false
    )
  }

  private fun emitCurrent(connectedDevice: AudioDeviceInfo? = null) {
    val device = currentOutput()
    listener?.onOutputDeviceChanged(
      device?.productName?.toString() ?: "Unknown output",
      device?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
      isBluetoothType(device?.type),
      connectedDevice != null && connectedDevice.id == device?.id
    )
  }

  private fun isPrimaryOutput(device: AudioDeviceInfo): Boolean {
    val t = device.type
    return t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER ||
      t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE ||
      t == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
      t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
      t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
      t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
      t == AudioDeviceInfo.TYPE_BLE_HEADSET ||
      t == AudioDeviceInfo.TYPE_BLE_SPEAKER ||
      t == AudioDeviceInfo.TYPE_USB_HEADSET ||
      t == AudioDeviceInfo.TYPE_USB_DEVICE
  }

  private fun isWiredOrUsb(type: Int): Boolean =
    type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
      type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
      type == AudioDeviceInfo.TYPE_USB_HEADSET ||
      type == AudioDeviceInfo.TYPE_USB_DEVICE

  private fun isBluetoothType(type: Int?): Boolean = when (type) {
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
    AudioDeviceInfo.TYPE_BLE_HEADSET,
    AudioDeviceInfo.TYPE_BLE_SPEAKER -> true
    else -> false
  }
}
