package com.btplayer.core

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.util.Log

/**
 * Watches audio output devices. Connected devices whose names match the
 * Musungo Force-One protocol keywords (Musungo / Force One / Cicada / Nesty)
 * raise [Listener.onMusungoDevice] so JS can arm the Musungo Signature preset.
 * Builtin-speaker transitions drive the Phone Speaker Safe shelf.
 */
class BluetoothProfileMonitor(private val context: Context) {

  interface Listener {
    fun onMusungoDevice(name: String)
    fun onOutputDeviceChanged(name: String, isBuiltinSpeaker: Boolean, isBluetooth: Boolean)
  }

  companion object {
    const val TAG = "BtProfileMonitor"
    private val KEYWORDS = Regex("musungo|force one|forceone|cicada|nesty", RegexOption.IGNORE_CASE)
  }

  var listener: Listener? = null
  private var registered = false

  private val callback = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
      addedDevices.forEach { reportAdded(it) }
      emitCurrent()
    }

    override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
      emitCurrent()
    }
  }

  private fun reportAdded(device: AudioDeviceInfo) {
    if (!device.isSink) return
    val name = device.productName?.toString() ?: return
    if (KEYWORDS.containsMatchIn(name)) {
      Log.i(TAG, "Musungo Force-One device connected: $name")
      listener?.onMusungoDevice(name)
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
    return am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
      .firstOrNull { it.isSink && isPrimaryOutput(it) }
  }

  fun currentOutputInfo(): Map<String, Any?> {
    val device = currentOutput()
    val name = device?.productName?.toString() ?: "Unknown output"
    return mapOf(
      "name" to name,
      "isBuiltinSpeaker" to (device?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER),
      "isBluetooth" to isBluetoothType(device?.type),
      "musungo" to (device?.productName?.toString()?.let { KEYWORDS.containsMatchIn(it) } ?: false)
    )
  }

  private fun emitCurrent() {
    val info = currentOutputInfo()
    listener?.onOutputDeviceChanged(
      info["name"] as String,
      info["isBuiltinSpeaker"] as Boolean,
      info["isBluetooth"] as Boolean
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

  private fun isBluetoothType(type: Int?): Boolean = when (type) {
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
    AudioDeviceInfo.TYPE_BLE_HEADSET,
    AudioDeviceInfo.TYPE_BLE_SPEAKER -> true
    else -> false
  }
}
