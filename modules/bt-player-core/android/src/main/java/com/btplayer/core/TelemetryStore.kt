// ─── ENGINE 1: SQLite play telemetry + Daily Auto-Favorites ranking ────────────
// Every finished/skipped track feeds: play_count, completion_rate (finished >
// 80% of duration), last_played_timestamp, time_of_day_bucket. The pinned
// "Everyday Favorites (Auto)" list ranks by
//   score = play_count * completion_rate + recency_boost
// regenerated at midnight (or manual refresh) in JS from dailyFavorites().

package com.btplayer.core

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject

class TelemetryStore(context: Context) : SQLiteOpenHelper(
  context.applicationContext, "bt_telemetry.db", null, 1
) {
  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL(
      """CREATE TABLE IF NOT EXISTS telemetry (
        track_id TEXT PRIMARY KEY,
        play_count INTEGER NOT NULL DEFAULT 0,
        finishes INTEGER NOT NULL DEFAULT 0,
        last_played INTEGER NOT NULL DEFAULT 0,
        bucket TEXT NOT NULL DEFAULT 'Afternoon'
      )"""
    )
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

  fun record(trackId: String, positionMs: Long, durationMs: Long) {
    if (trackId.isBlank()) return
    val now = System.currentTimeMillis()
    val completed = durationMs > 0 && positionMs >= (durationMs * 8) / 10
    val hour = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY)
    val bucket = when {
      hour < 12 -> "Morning"
      hour < 18 -> "Afternoon"
      else -> "Late Night"
    }
    writableDatabase.execSQL(
      """INSERT INTO telemetry(track_id, play_count, finishes, last_played, bucket)
         VALUES(?, 1, ?, ?, ?)
         ON CONFLICT(track_id) DO UPDATE SET
           play_count = play_count + 1,
           finishes = finishes + excluded.finishes,
           last_played = excluded.last_played,
           bucket = excluded.bucket""",
      arrayOf(trackId, if (completed) 1 else 0, now, bucket)
    )
  }

  fun favorites(limit: Int): String {
    val out = JSONArray()
    val now = System.currentTimeMillis()
    val dayMs = 86_400_000L
    readableDatabase.rawQuery(
      """SELECT track_id, play_count, finishes, last_played, bucket
         FROM telemetry WHERE play_count > 0 ORDER BY last_played DESC LIMIT 500""",
      null
    ).use { c ->
      while (c.moveToNext()) {
        val trackId = c.getString(0)
        val plays = c.getInt(1).coerceAtLeast(1)
        val finishes = c.getInt(2)
        val lastPlayed = c.getLong(3)
        val bucket = c.getString(4)
        val completionRate = finishes.toDouble() / plays
        val ageDays = ((now - lastPlayed) / dayMs).toDouble().coerceAtMost(30.0)
        val recencyBoost = (30.0 - ageDays) / 30.0
        val score = plays * completionRate + recencyBoost
        out.put(
          JSONObject()
            .put("trackId", trackId)
            .put("playCount", plays)
            .put("finishes", finishes)
            .put("completionRate", completionRate)
            .put("lastPlayed", lastPlayed)
            .put("bucket", bucket)
            .put("score", score)
        )
      }
    }
    // rank by score desc, cut at limit
    val ranked = ArrayList<JSONObject>()
    for (i in 0 until out.length()) ranked.add(out.getJSONObject(i))
    ranked.sortByDescending { it.optDouble("score", 0.0) }
    val top = JSONArray()
    for (i in 0 until ranked.size.coerceAtMost(limit)) top.put(ranked[i])
    return top.toString()
  }

  /** Flat map for JS list sorting: { "<trackId>": { "plays": n, "last": ts } }. */
  fun allStatsJson(): String {
    val out = JSONObject()
    readableDatabase.rawQuery(
      "SELECT track_id, play_count, last_played FROM telemetry WHERE play_count > 0",
      null
    ).use { c ->
      while (c.moveToNext()) {
        out.put(
          c.getString(0),
          JSONObject().put("plays", c.getInt(1)).put("last", c.getLong(2))
        )
      }
    }
    return out.toString()
  }
}
