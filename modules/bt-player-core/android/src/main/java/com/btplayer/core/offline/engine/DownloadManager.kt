package com.btplayer.core.offline.engine

import com.btplayer.core.offline.data.DownloadDao
import com.btplayer.core.offline.data.DownloadTask

/** Small Room-backed queue facade shared by the feed pool and offline vault UI. */
class DownloadManager(private val dao: DownloadDao) {
  fun add(candidates: List<DownloadTask>): Int = candidates.count { dao.insert(it) != -1L }

  fun statistics(maxAttempts: Int = 3): Map<String, Int> = mapOf(
    "READY" to dao.readyCount(),
    "QUEUED" to dao.queuedCount(maxAttempts),
    "FAILED" to dao.failedCount(),
    "DOWNLOADING" to dao.downloadingCount()
  )
}
